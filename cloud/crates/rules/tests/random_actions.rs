//! Runs random actions on a made-up family and checks after each one that the books are right:
//! nothing is below zero, nothing is paid twice, and every second used is a second that was given.
//!
//! The family does what the Worker will: it loads the state a change takes, and stores it only when
//! the change is accepted. Any earlier action can be sent again, with the same IDs and at any later
//! time, so repeats, late ticks and late answers come up all the time.

#![allow(clippy::unwrap_used, clippy::panic, clippy::indexing_slicing)]

use std::collections::{BTreeMap, HashSet};

use jiff::civil::Date;
use proptest::prelude::*;
use rules::bank::Bank;
use rules::chores::{LATE_DAYS, Occurrence, State, Task, Tick};
use rules::day::{
    AllowedHours, HoursNow, OpenHours, TimeOfDay, Weekdays, Window, add_days, occurrence_id, zone,
};
use rules::ipad::{Choice, End, Ipad, TimeRequest};
use rules::points::{Entry, Kind, Points};
use rules::rewards::{self, Redemption, Reward, Screen, ScreenTime, redeem};
use rules::tv::{OpenFor, Power, Session, Tv, Tvs, Viewer, Watcher, Why};
use rules::{By, HOUSE_SECONDS, Moment, Now, Refusal};
use uuid::Uuid;

const CHILDREN: usize = 2;
const TASKS: usize = 3;
const REWARDS: usize = 3;
const TVS: usize = 2;

/// Things are chosen by number, and some numbers pick from everything of a kind there ever was.
#[derive(Clone, Debug)]
enum Action {
    /// Seconds.
    Wait(i64),
    /// Task, step, days ago.
    Tick(usize, usize, i64, By),
    /// These three pick any earlier finish.
    Approve(usize),
    Reject(usize),
    Undo(usize),
    /// Task, its new child, its new points.
    EditTask(usize, usize, i64),
    /// Child, points.
    Correct(usize, i64),
    /// Child, reward.
    Redeem(usize, usize, By),
    /// Any earlier redemption, and what to do with it.
    DecideReward(usize, usize),
    /// Child, seconds.
    Give(usize, Screen, i64),
    /// Child, any earlier credit.
    TakeBack(usize, Screen, usize),
    /// Child, seconds.
    StartIpad(usize, i64, By),
    /// Child, what, whether the time is put back.
    EndIpad(usize, End, bool),
    /// Child.
    Ask(usize),
    Answer(usize, Choice),
    /// TV, a child or the parents, whether the child does it from their own iPad.
    StartTv(usize, Option<usize>, bool),
    AnswerTv(usize, Option<usize>),
    StopTv(usize),
    ReportTv(usize, Power),
    /// TV, and for how long.
    OpenTv(usize, usize),
    /// TV, from and to in hours.
    TvHours(usize, Option<(usize, usize)>),
    /// Sends any earlier action again.
    Again(usize),
}

fn action() -> impl Strategy<Value = Action> {
    use Action::*;
    let child = || 0..CHILDREN;
    let tv = || 0..TVS;
    let any_one = || 0..1000_usize;
    let by = || prop_oneof![Just(By::Child), Just(By::Parent)];
    let screen = || prop_oneof![Just(Screen::Ipad), Just(Screen::Tv)];
    let watcher = || proptest::option::weighted(0.8, 0..CHILDREN);
    let seconds = || prop_oneof![1..90_i64, 1..7200_i64];
    let days_ago = prop_oneof![4 => Just(0_i64), 2 => 1..3_i64, 1 => -1..5_i64];
    let what = prop_oneof![Just(End::Now), Just(End::Queued)];
    let choice = prop_oneof![
        Just(Choice::HalfHour),
        Just(Choice::Hour),
        Just(Choice::AllDay),
        Just(Choice::No)
    ];
    let power = prop_oneof![Just(Power::On), Just(Power::Off), Just(Power::Unknown)];
    let hours = proptest::option::of((0..24_usize, 0..24_usize));
    prop_oneof![
        4 => (0..400_i64).prop_map(Wait),
        3 => (0..7200_i64).prop_map(Wait),
        1 => (0..100_000_i64).prop_map(Wait),
        9 => (0..TASKS, 0..2_usize, days_ago, by()).prop_map(|(t, s, d, by)| Tick(t, s, d, by)),
        6 => any_one().prop_map(Approve),
        2 => any_one().prop_map(Reject),
        3 => any_one().prop_map(Undo),
        1 => (0..TASKS, child(), 0..9_i64).prop_map(|(t, c, points)| EditTask(t, c, points)),
        2 => (child(), -9..9_i64).prop_map(|(c, points)| Correct(c, points)),
        5 => (child(), 0..REWARDS, by()).prop_map(|(c, r, by)| Redeem(c, r, by)),
        5 => (any_one(), 0..4_usize).prop_map(|(r, how)| DecideReward(r, how)),
        2 => (child(), screen(), seconds()).prop_map(|(c, s, seconds)| Give(c, s, seconds)),
        1 => (child(), screen(), any_one()).prop_map(|(c, s, credit)| TakeBack(c, s, credit)),
        5 => (child(), seconds(), by()).prop_map(|(c, seconds, by)| StartIpad(c, seconds, by)),
        2 => (child(), what, any::<bool>()).prop_map(|(c, what, back)| EndIpad(c, what, back)),
        2 => child().prop_map(Ask),
        2 => (child(), choice).prop_map(|(c, choice)| Answer(c, choice)),
        6 => (tv(), watcher(), any::<bool>()).prop_map(|(t, w, own)| StartTv(t, w, own)),
        2 => (tv(), watcher()).prop_map(|(t, w)| AnswerTv(t, w)),
        2 => tv().prop_map(StopTv),
        3 => (tv(), power).prop_map(|(t, power)| ReportTv(t, power)),
        1 => (tv(), 0..5_usize).prop_map(|(t, how)| OpenTv(t, how)),
        1 => (tv(), hours).prop_map(|(t, hours)| TvHours(t, hours)),
        6 => any_one().prop_map(Again),
    ]
}

struct Family {
    now: Now,
    children: Vec<Uuid>,
    tasks: Vec<Task>,
    rewards: Vec<Reward>,
    ledger: Vec<Entry>,
    occurrences: BTreeMap<Uuid, Occurrence>,
    /// Every accepted finish, with its occurrence.
    finishes: Vec<(Uuid, Uuid)>,
    redemptions: Vec<Redemption>,
    ipads: Vec<Ipad>,
    requests: Vec<Option<TimeRequest>>,
    tvs: Tvs,
    /// For each child: iPad seconds that a parent ended early and didn't put back.
    lost: Vec<i64>,
    /// For each child: when their iPad was told it locks.
    told: Vec<Option<Moment>>,
    /// For each credit that was canceled or taken back: how much of it was used by then.
    closed: BTreeMap<Uuid, i64>,
    /// Every TV session that was seen running.
    sessions: HashSet<Uuid>,
    done: Vec<Sent>,
}

/// An action, with the number its IDs are made from and the day it was first sent.
#[derive(Clone)]
struct Sent {
    action: Action,
    number: u128,
    day: Date,
}

/// The IDs of one action: they are the same when it is sent again.
fn id(action: u128, part: u128) -> Uuid {
    Uuid::from_u128(action << 64 | part)
}

fn clock(hour: usize) -> TimeOfDay {
    TimeOfDay::parse(&format!("{hour:02}:00")).unwrap()
}

impl Family {
    fn new(start: Moment, zone_name: &str) -> Self {
        let zone = zone(zone_name).unwrap();
        let mut now = Now {
            at: start,
            zone,
            first_day: Date::MIN,
        };
        now.first_day = add_days(now.today(), -1);
        let children: Vec<_> = (1..=CHILDREN as u128).map(|n| id(0, n)).collect();
        let window = |from, to| Window {
            from: clock(from),
            to: clock(to),
        };
        let hours = AllowedHours::new(window(8, 20), window(7, 22)).unwrap();
        let task = |n: u128, points, days, steps: &[u128]| Task {
            id: id(0, 10 + n),
            child: children[n as usize % CHILDREN],
            points,
            days,
            since: Date::MIN,
            steps: steps.iter().map(|step| id(0, 20 + step)).collect(),
        };
        let reward = |n: u128, cost, time| Reward {
            id: id(0, 30 + n),
            cost,
            available: true,
            time,
        };
        let time = |screen, seconds| Some(ScreenTime { screen, seconds });
        let ipad = |hours| Ipad {
            hours,
            bank: Bank::default(),
            windows: Vec::new(),
        };
        let viewer = |child, hours| Viewer {
            child,
            hours,
            bank: Bank::default(),
        };
        let tv = |n| Tv {
            id: id(0, 40 + n),
            power: Power::Unknown,
            open_hours: None,
            open_until: None,
            question: None,
            session: None,
        };
        let mut family = Self {
            tasks: vec![
                task(0, 3, Weekdays::EVERY, &[]),
                task(1, 5, Weekdays::EVERY, &[0, 1]),
                task(2, 0, Weekdays(0b0111110), &[]),
            ],
            rewards: vec![
                reward(0, 4, None),
                reward(1, 5, time(Screen::Ipad, 1800)),
                reward(2, 3, time(Screen::Tv, 1000)),
            ],
            ledger: Vec::new(),
            occurrences: BTreeMap::new(),
            finishes: Vec::new(),
            redemptions: Vec::new(),
            ipads: vec![ipad(Some(hours)), ipad(None)],
            requests: vec![None; CHILDREN],
            tvs: Tvs {
                tvs: (0..TVS as u128).map(tv).collect(),
                viewers: vec![viewer(children[0], Some(hours)), viewer(children[1], None)],
                ended: Vec::new(),
            },
            lost: vec![0; CHILDREN],
            told: vec![None; CHILDREN],
            closed: BTreeMap::new(),
            sessions: HashSet::new(),
            done: Vec::new(),
            children,
            now,
        };
        for child in 0..CHILDREN {
            family.run(Action::Correct(child, 25));
            family.run(Action::Give(child, Screen::Ipad, 7200));
            family.run(Action::Give(child, Screen::Tv, 3600));
        }
        family
    }

    fn points(&self, child: Uuid, source: Uuid) -> Points {
        let of_child = self.ledger.iter().filter(|e| e.child == child);
        let entries = self.ledger.iter().filter(|e| e.source == source);
        Points {
            child,
            balance: of_child.map(|e| e.points).sum(),
            entries: entries.cloned().collect(),
        }
    }

    fn store_points(&mut self, points: Points) {
        for entry in points.entries {
            if !self.ledger.contains(&entry) {
                self.ledger.push(entry);
            }
        }
    }

    fn run(&mut self, action: Action) {
        // A repeat is about the same thing as the first time, so the choice is made only once.
        let of_finishes = |nth| nth % self.finishes.len().max(1);
        let of_redemptions = |nth| nth % self.redemptions.len().max(1);
        let action = match action {
            Action::Approve(nth) => Action::Approve(of_finishes(nth)),
            Action::Reject(nth) => Action::Reject(of_finishes(nth)),
            Action::Undo(nth) => Action::Undo(of_finishes(nth)),
            Action::DecideReward(nth, how) => Action::DecideReward(of_redemptions(nth), how),
            action => action,
        };
        let sent = match action {
            Action::Again(nth) if !self.done.is_empty() => self.done[nth % self.done.len()].clone(),
            action => Sent {
                action,
                number: self.done.len() as u128 + 1,
                day: self.now.today(),
            },
        };
        // A refusal is a fine answer. What counts is that the books are right after it.
        let _ = self.change(&sent);
        self.done.push(sent);
        self.check();
    }

    fn change(&mut self, sent: &Sent) -> Result<(), Refusal> {
        let now = self.now.clone();
        let new = |part| id(sent.number, part);
        // Starting time again makes new windows: only the caller can tell that it is a repeat.
        let mut windows: u128 = self
            .ipads
            .iter()
            .map(|ipad| ipad.windows.len() as u128)
            .sum();
        let new_id = || {
            windows += 1;
            id(sent.number, 100 + windows)
        };
        let action = &sent.action;
        match *action {
            Action::Wait(seconds) => self.now.at = now.at + seconds,
            Action::Tick(task, step, days_ago, by) => {
                let task = self.tasks[task].clone();
                let day = add_days(sent.day, -days_ago);
                let key = occurrence_id(task.id, day);
                let known = self.occurrences.get(&key).cloned();
                let mut occurrence = known.unwrap_or_else(|| Occurrence::new(&task, day));
                let mut points = self.points(task.child, key);
                let step = task.steps.get(step).copied();
                occurrence.tick(
                    &task,
                    Tick {
                        id: new(1),
                        step,
                        by,
                    },
                    &mut points,
                    &now,
                )?;
                assert!(day >= now.first_day && day >= task.since && task.days.has(day));
                assert!((0..=LATE_DAYS).any(|late| day == add_days(now.today(), -late)));
                assert_eq!(occurrence.child, task.child, "it would pay the wrong child");
                assert_eq!(occurrence.points, task.points);
                if occurrence.state != State::Open {
                    self.finishes.push((new(1), key));
                }
                self.occurrences.insert(key, occurrence);
                self.store_points(points);
            }
            Action::Approve(nth) | Action::Reject(nth) | Action::Undo(nth) => {
                let (finish, key) = *self.finishes.get(nth).ok_or(Refusal::NotFound)?;
                let mut occurrence = self.occurrences[&key].clone();
                let mut points = self.points(occurrence.child, key);
                let before = occurrence.state;
                let decided = match action {
                    Action::Approve(..) => {
                        occurrence.approve(finish, &mut points, &now)?;
                        State::Waiting(finish)
                    }
                    Action::Reject(..) => {
                        occurrence.reject(finish, None)?;
                        State::Waiting(finish)
                    }
                    _ => {
                        occurrence.undo(finish, new(2), &mut points)?;
                        State::Done(finish)
                    }
                };
                assert_eq!(before, decided, "a late answer decided another finish");
                self.occurrences.insert(key, occurrence);
                self.store_points(points);
            }
            Action::EditTask(task, child, points) => {
                let task = &mut self.tasks[task];
                if task.child != self.children[child] {
                    task.child = self.children[child];
                    task.since = now.today();
                }
                task.points = points;
                let today = occurrence_id(task.id, now.today());
                if let Some(occurrence) = self.occurrences.get_mut(&today) {
                    occurrence.follow_edit(task);
                }
            }
            Action::Correct(child, points) => {
                let mut book = self.points(self.children[child], new(1));
                book.correct(new(1), points)?;
                self.store_points(book);
            }
            Action::Redeem(child, reward, by) => {
                let reward = &self.rewards[reward];
                let mut points = self.points(self.children[child], new(1));
                let mut tvs = self.tvs.clone();
                let mut ipad = self.ipads[child].clone();
                let bank = match reward.time {
                    Some(time) if time.screen == Screen::Tv => {
                        tvs.bank(self.children[child], &now)?
                    }
                    _ => &mut ipad.bank,
                };
                let redemption = redeem(reward, new(1), by, &mut points, bank)?;
                self.redemptions.push(redemption);
                self.store_points(points);
                self.ipads[child] = ipad;
                self.tvs = tvs;
            }
            Action::DecideReward(nth, how) => {
                let mut redemption = self
                    .redemptions
                    .get(nth)
                    .cloned()
                    .ok_or(Refusal::NotFound)?;
                let mut points = self.points(redemption.child, redemption.id);
                let child = self.number_of(redemption.child);
                let mut tvs = self.tvs.clone();
                let mut ipad = self.ipads[child].clone();
                let before = redemption.state;
                match how {
                    0 => redemption.approve()?,
                    1 => redemption.reject(new(1), &mut points)?,
                    2 => redemption.give()?,
                    _ => {
                        let bank = match redemption.time {
                            Some(time) if time.screen == Screen::Tv => {
                                tvs.bank(redemption.child, &now)?
                            }
                            _ => &mut ipad.bank,
                        };
                        redemption.cancel(new(1), &mut points, bank)?;
                        tvs.settle(&now);
                    }
                }
                let decided = if how < 2 {
                    rewards::State::Waiting
                } else {
                    before
                };
                assert_eq!(before, decided, "a reward was decided twice");
                self.redemptions[nth] = redemption;
                self.store_points(points);
                self.ipads[child] = ipad;
                self.tvs = tvs;
            }
            Action::Give(child, screen, seconds) => match screen {
                Screen::Ipad => self.ipads[child].bank.add(new(1), None, seconds)?,
                Screen::Tv => self.change_tvs(|tvs, children| {
                    tvs.bank(children[child], &now)?.add(new(1), None, seconds)
                })?,
            },
            Action::TakeBack(child, screen, nth) => {
                let take = |bank: &mut Bank| {
                    let nth = nth % bank.credits.len().max(1);
                    let credit = bank.credits.get(nth).ok_or(Refusal::NotFound)?.id;
                    bank.take_back(credit)
                };
                match screen {
                    Screen::Ipad => _ = take(&mut self.ipads[child].bank)?,
                    Screen::Tv => self.change_tvs(|tvs, children| {
                        take(tvs.bank(children[child], &now)?)?;
                        tvs.settle(&now);
                        Ok(())
                    })?,
                }
            }
            Action::StartIpad(child, seconds, by) => {
                let mut ipad = self.ipads[child].clone();
                let started = ipad.start(seconds, by, &now, new_id)?;
                assert!(started.starts >= now.at && started.ends - started.starts <= seconds);
                if let (By::Child, Some(hours)) = (by, ipad.hours) {
                    let closes = match hours.status(&now) {
                        HoursNow::Open { closes } => closes,
                        HoursNow::Closed { .. } => panic!("started outside the allowed hours"),
                    };
                    assert!(started.ends <= closes);
                }
                self.ipads[child] = ipad;
            }
            Action::EndIpad(child, what, put_back) => {
                let mut ipad = self.ipads[child].clone();
                let ended = ipad.end_early(what, put_back, &now)?;
                assert!(put_back || ended.put_back == 0);
                self.lost[child] += ended.cut - ended.put_back;
                self.ipads[child] = ipad;
                self.told[child] = None; // the one way it may end sooner than it was told
            }
            Action::Ask(child) => {
                let (request, _) = TimeRequest::ask(self.requests[child].clone(), new(1), &now)?;
                self.requests[child] = Some(request);
            }
            Action::Answer(child, choice) => {
                let mut request = self.requests[child].clone().ok_or(Refusal::NotFound)?;
                let mut ipad = self.ipads[child].clone();
                let waiting = request.answer.is_none();
                request.answer(choice, &mut ipad, new(1), &now, new_id)?;
                assert!(waiting, "a request was answered twice");
                self.requests[child] = Some(request);
                self.ipads[child] = ipad;
            }
            Action::StartTv(tv, watcher, own) => self.change_tvs(|tvs, children| {
                let tv = tvs.tvs[tv].id;
                match watcher {
                    Some(child) if own => tvs.start_own(tv, children[child], new(1), &now),
                    _ => tvs.start(tv, who(watcher, children), new(1), &now),
                }
            })?,
            Action::AnswerTv(tv, watcher) => self.change_tvs(|tvs, children| {
                let question = tvs.tvs[tv].question.as_ref().ok_or(Refusal::NotFound)?.id;
                tvs.answer(question, Some(who(watcher, children)), new(1), &now)
            })?,
            Action::StopTv(tv) => {
                self.change_tvs(|tvs, _| tvs.stop(tvs.tvs[tv].id, Why::Done, &now))?;
            }
            Action::ReportTv(tv, power) => self.change_tvs(|tvs, _| {
                tvs.report_power(tvs.tvs[tv].id, power, new(1), &now)
                    .map(drop)
            })?,
            Action::OpenTv(tv, how) => self.change_tvs(|tvs, _| {
                let tv = tvs.tvs[tv].id;
                match how {
                    0 => tvs.open(tv, OpenFor::Hour, &now),
                    1 => tvs.open(tv, OpenFor::TwoHours, &now),
                    2 => tvs.open(tv, OpenFor::AllDay, &now),
                    3 => tvs.keep_open(tv, &now),
                    _ => tvs.close(tv),
                }
            })?,
            Action::TvHours(tv, hours) => {
                let hours = match hours {
                    Some((from, to)) => {
                        Some(OpenHours::new(clock(from), clock(to), Weekdays::EVERY)?)
                    }
                    None => None,
                };
                self.change_tvs(|tvs, _| tvs.set_open_hours(tvs.tvs[tv].id, hours, &now))?;
            }
            Action::Again(..) => {}
        }
        Ok(())
    }

    fn change_tvs(
        &mut self,
        change: impl FnOnce(&mut Tvs, &[Uuid]) -> Result<(), Refusal>,
    ) -> Result<(), Refusal> {
        let mut tvs = self.tvs.clone();
        change(&mut tvs, &self.children)?;
        self.tvs = tvs;
        Ok(())
    }

    fn check(&mut self) {
        let mut ids = HashSet::new();
        assert!(self.ledger.iter().all(|e| ids.insert(e.id)));
        let net = |source| -> i64 {
            self.ledger
                .iter()
                .filter(|e| e.source == source)
                .map(|e| e.points)
                .sum()
        };
        for occurrence in self.occurrences.values() {
            let paid = matches!(occurrence.state, State::Done(_));
            assert_eq!(net(occurrence.id), if paid { occurrence.points } else { 0 });
            if let State::Waiting(finish) = occurrence.state {
                assert!(
                    !self.ledger.iter().any(|e| e.id == finish),
                    "it can't be approved"
                );
            }
        }
        for entry in self.ledger.iter().filter(|e| e.kind == Kind::Award) {
            assert!(self.occurrences[&entry.source].day >= self.now.first_day);
        }
        for r in &self.redemptions {
            let back = r.cost + net(r.id);
            match r.state {
                rewards::State::Rejected => assert_eq!(back, r.cost),
                rewards::State::Canceled => assert!((0..=r.cost).contains(&back)),
                _ => assert_eq!(back, 0),
            }
        }
        for n in 0..CHILDREN {
            assert!(self.points(self.children[n], Uuid::nil()).balance >= 0);
            self.check_ipad(n);
            self.check_tv(n);
        }
        let banks = self.ipads.iter().map(|ipad| &ipad.bank);
        let banks = banks.chain(self.tvs.viewers.iter().map(|v| &v.bank));
        for credit in banks.flat_map(|bank| &bank.credits).filter(|c| c.closed) {
            self.closed.insert(credit.id, credit.used);
        }
        let running = self.tvs.tvs.iter().filter_map(|tv| tv.session.as_ref());
        let running: HashSet<_> = running.map(|s| s.id).collect();
        let mut known = running.clone();
        known.extend(self.tvs.ended.iter().map(|e| e.session.id));
        assert!(self.sessions.is_subset(&known), "a session went missing");
        self.sessions.extend(running);
        for allowed in self.tvs.house_answer(&self.now) {
            assert!((1..=HOUSE_SECONDS).contains(&allowed.seconds));
            let tv = self.tvs.tvs.iter().find(|tv| tv.id == allowed.tv).unwrap();
            if tv.closes(self.now.at, &self.now.zone).is_none() {
                let (end, why) = self.tvs.planned_end(tv.session.as_ref().unwrap());
                // Into open hours it simply stays on.
                assert!(why == Why::OpenHours || allowed.seconds < end - self.now.at);
            }
        }
    }

    fn check_ipad(&mut self, child: usize) {
        let ipad = &self.ipads[child];
        let run: i64 = ipad.windows.iter().map(|w| w.ends - w.starts).sum();
        assert_eq!(used(&ipad.bank), run + self.lost[child]);
        assert!(ipad.windows.iter().all(|w| w.starts <= w.ends));
        let ran: Vec<_> = ipad.windows.iter().filter(|w| w.starts < w.ends).collect();
        assert!(
            ran.is_sorted_by(|a, b| a.ends <= b.starts),
            "windows overlap"
        );
        self.check_closed(&ipad.bank);

        // Time that has started runs to the end the iPad was told.
        let until = ipad.unlocked_until(&self.now);
        if let Some(told) = self.told[child].filter(|told| *told > self.now.at) {
            assert!(until >= Some(told));
        }
        self.told[child] = until;
        assert!((0..=HOUSE_SECONDS).contains(&ipad.games_seconds(&self.now)));
    }

    fn check_tv(&self, child: usize) {
        let watcher = Watcher::Child(self.children[child]);
        let running = self.tvs.tvs.iter().filter_map(|tv| tv.session.as_ref());
        let running: Vec<&Session> = running.filter(|s| s.watcher == watcher).collect();
        assert!(running.len() <= 1);
        let ended = self
            .tvs
            .ended
            .iter()
            .filter(|e| e.session.watcher == watcher);
        let mut charged: i64 = running.iter().map(|s| s.charged).sum();
        for ended in ended {
            // A child pays for exactly the time they watched: not past their hours, and not once
            // the TV is open for everyone.
            assert_eq!(ended.session.charged, ended.at - ended.session.started);
            assert!(ended.session.hours_end.is_none_or(|end| ended.at <= end));
            assert!(ended.session.tv_opens.is_none_or(|opens| ended.at <= opens));
            charged += ended.session.charged;
        }
        assert_eq!(used(&self.tvs.viewers[child].bank), charged);
        self.check_closed(&self.tvs.viewers[child].bank);
    }

    /// Time that was canceled or taken back can't be used after that.
    fn check_closed(&self, bank: &Bank) {
        for credit in bank.credits.iter().filter(|c| c.closed) {
            assert!(
                self.closed
                    .get(&credit.id)
                    .is_none_or(|used| *used == credit.used)
            );
        }
    }

    fn number_of(&self, child: Uuid) -> usize {
        self.children.iter().position(|c| *c == child).unwrap()
    }
}

/// The seconds used from a bank, which can never be more than were banked.
fn used(bank: &Bank) -> i64 {
    let mut ids = HashSet::new();
    assert!(bank.credits.iter().all(|c| ids.insert(c.id)));
    assert!(
        bank.credits
            .iter()
            .all(|c| (0..=c.seconds).contains(&c.used))
    );
    bank.credits.iter().map(|c| c.used).sum()
}

fn who(watcher: Option<usize>, children: &[Uuid]) -> Watcher {
    watcher.map_or(Watcher::Parents, |child| Watcher::Child(children[child]))
}

/// Shortly before a night when the clocks change.
fn start() -> impl Strategy<Value = (Moment, &'static str)> {
    let around = prop_oneof![
        Just((1_772_800_000, "America/New_York")), // March 6, 2026
        Just((1_793_400_000, "America/New_York")), // October 30, 2026
        Just((1_788_500_000, "America/Santiago")), // September 4, 2026
    ];
    (around, 0..100_000_i64).prop_map(|((at, zone), later)| (Moment(at + later), zone))
}

proptest! {
    #[test]
    fn the_books_stay_right(
        (start, zone) in start(),
        actions in proptest::collection::vec(action(), 1..200),
    ) {
        let mut family = Family::new(start, zone);
        for action in actions {
            family.run(action);
        }
    }
}
