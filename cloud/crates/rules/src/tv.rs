//! TV time. A TV is off the network until someone says who is watching:
//!
//! - **Parents** are never charged. Their session ends after four hours, so a missed "off" can't
//!   leave a TV on all night.
//! - **A child** uses their banked TV time, second by second. It ends when that runs out, or when
//!   their allowed hours end, and can't start outside them.
//! - **An open TV** is simply on: nobody is asked and nobody's time runs. It is open in its open
//!   hours, or while a parent has opened it.
//!
//! The house turns the TVs on, so a child's time needs it to be in touch. It can't start while the
//! house is silent. If the house goes silent later, the session ends when its last answer has run out
//! and the TV is closed at the latest, and the rest of the time stays banked. A session that someone
//! ends costs what was used until then, though the house may keep the TV on until its last answer
//! runs out.
//!
//! A session's end is worked out from what is stored, so reading never writes. Changes start with
//! `settle`, which ends what is over at the moment it ended, however late that is.

use jiff::tz::TimeZone;
use uuid::Uuid;

use crate::bank::Bank;
use crate::day::{AllowedHours, HoursNow, OpenHours, add_days, start_of};
use crate::{Asked, HOUSE_SECONDS, Moment, Now, REMIND_AFTER, Refusal};

/// The longest a parents' session lasts.
pub const PARENTS_MAX: i64 = 4 * 60 * 60;

/// How long before a session ends the house takes the TV off the network. Streaming apps play on
/// from what they have loaded for about this long. A child with no more than this can't start: the TV
/// would stay off while they pay.
pub const EARLY_CUT: i64 = 60;

/// After how long without a question the house counts as out of touch. It asks every few seconds, so
/// by then ten or more in a row are missing: more than a hiccup or a restart of its program. A child
/// who starts just before that pays for less than five minutes, until the last answer runs out.
pub const HOUSE_SILENT_AFTER: i64 = 60;

/// How far ahead a parent can open a TV.
pub const OPEN_MAX: i64 = 24 * 60 * 60;

/// All the household's TVs and the children who may watch.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Tvs {
    pub tvs: Vec<Tv>,
    pub viewers: Vec<Viewer>,
    /// When the house last asked which TVs may be on (`house_answer`). None: never.
    pub house_asked: Option<Moment>,
    /// The sessions a change ended, to store as history.
    pub ended: Vec<Ended>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Tv {
    pub id: Uuid,
    pub power: Power,
    pub open_hours: Option<OpenHours>,
    /// A parent opened it until then. A time in the past means nothing.
    pub open_until: Option<Moment>,
    pub question: Option<Question>,
    pub session: Option<Session>,
}

/// The last thing the house said about a TV.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Power {
    Unknown,
    On,
    Off,
}

/// "Who's watching?", waiting for an answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    pub id: Uuid,
    pub asked: Moment,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Watcher {
    Parents,
    Child(Uuid),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Session {
    pub id: Uuid,
    pub watcher: Watcher,
    pub started: Moment,
    /// When the child's allowed hours end, as they were at the start.
    pub hours_end: Option<Moment>,
    /// When the TV's open hours begin. From then on it costs nobody anything.
    pub tv_opens: Option<Moment>,
    /// The seconds already used from the child's bank.
    pub charged: i64,
}

/// A live child, and what they can watch with.
#[derive(Clone, Debug, PartialEq)]
pub struct Viewer {
    pub child: Uuid,
    /// None: any time.
    pub hours: Option<AllowedHours>,
    pub bank: Bank,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ended {
    pub tv: Uuid,
    pub session: Session,
    pub at: Moment,
    pub why: Why,
}

/// Why a session ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    TvOff,
    TimeUp,
    /// Someone pressed "Done watching".
    Done,
    /// A parent ended it, or let someone else watch.
    ParentEnded,
    OpenHours,
    ParentOpened,
    /// The house stopped asking, so the TV was closed.
    HouseSilent,
}

/// How long a parent opens a TV for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenFor {
    Hour,
    TwoHours,
    /// Until midnight.
    AllDay,
}

/// The answer the house gets for one TV: it may be on the network this many seconds. TVs without an
/// answer may not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Allowed {
    pub tv: Uuid,
    pub seconds: i64,
}

impl Tv {
    /// When a TV that is open at a moment closes. A parent's opening and open hours that touch are
    /// one run.
    pub fn closes(&self, at: Moment, zone: &TimeZone) -> Option<Moment> {
        let hours_close = |at| self.open_hours.and_then(|hours| hours.closes(at, zone));
        let opened = self.open_until.filter(|until| *until > at);
        let closes = opened.max(hours_close(at))?;
        Some(hours_close(closes).unwrap_or(closes))
    }

    fn is_open(&self, now: &Now) -> bool {
        self.closes(now.at, &now.zone).is_some()
    }

    fn next_opening(&self, at: Moment, zone: &TimeZone) -> Option<Moment> {
        self.open_hours.and_then(|hours| hours.next(at, zone))
    }
}

impl Tvs {
    /// The house asks which TVs may be on. Each answer is for at most five minutes. Store the state
    /// after it, like after any change: that the house asked keeps a child's session going.
    pub fn house_answer(&mut self, now: &Now) -> Vec<Allowed> {
        // First, or a session would run on through a silence that is over.
        self.settle(now);
        self.house_asked = self.house_asked.max(Some(now.at));
        let seconds = |tv: &Tv| match (tv.closes(now.at, &now.zone), &tv.session) {
            (Some(closes), _) => closes - now.at,
            (None, Some(session)) => self.time_up(session) - now.at - EARLY_CUT,
            (None, None) => 0,
        };
        self.tvs
            .iter()
            .map(|tv| Allowed {
                tv: tv.id,
                seconds: seconds(tv).min(HOUSE_SECONDS),
            })
            .filter(|allowed| allowed.seconds > 0)
            .collect()
    }

    /// Whether the house is out of touch: a child's TV time can't start.
    pub fn house_silent(&self, now: &Now) -> bool {
        self.house_asked
            .is_none_or(|asked| now.at - asked > HOUSE_SILENT_AFTER)
    }

    /// When a session ends if nobody ends it sooner and the house keeps asking, and why. This is what
    /// the screens show.
    pub fn planned_end(&self, session: &Session) -> (Moment, Why) {
        let time_up = self.time_up(session);
        match session.tv_opens {
            Some(opens) if opens <= time_up => (opens, Why::OpenHours),
            _ => (time_up, Why::TimeUp),
        }
    }

    /// When a session is over, as far as anyone knows now. A child's ends sooner than planned when the
    /// house is silent. Parents aren't charged, so theirs waits for the house.
    fn over(&self, session: &Session) -> (Moment, Why) {
        let planned = self.planned_end(session);
        // Without a question the TV was never on.
        let closed = self
            .house_asked
            .map_or(session.started, |asked| asked + HOUSE_SECONDS);
        if session.watcher != Watcher::Parents && closed < planned.0 {
            (closed, Why::HouseSilent)
        } else {
            planned
        }
    }

    /// When to call `settle` next: the soonest that a session can be over. It moves on while the house
    /// keeps asking, so look again then.
    pub fn settle_at(&self) -> Option<Moment> {
        let sessions = self.tvs.iter().filter_map(|tv| tv.session.as_ref());
        sessions.map(|session| self.over(session).0).min()
    }

    /// When a session's own time is over.
    fn time_up(&self, session: &Session) -> Moment {
        let left = match session.watcher {
            Watcher::Parents => PARENTS_MAX,
            Watcher::Child(child) => {
                let viewer = self.viewers.iter().find(|v| v.child == child);
                session.charged + viewer.map_or(0, |v| v.bank.left())
            }
        };
        let used_up = session.started + left;
        session.hours_end.map_or(used_up, |end| end.min(used_up))
    }

    /// Ends the sessions that are over, each at its own end, and drops the questions of TVs that
    /// opened. Every change does this first. Call it at `settle_at` too, so that history and the apps
    /// hear of it.
    pub fn settle(&mut self, now: &Now) {
        let over: Vec<_> = self
            .tvs
            .iter()
            .filter_map(|tv| Some((tv.id, self.over(tv.session.as_ref()?))))
            .filter(|(_, (end, _))| *end <= now.at)
            .collect();
        for (tv, (end, why)) in over {
            self.end_session(tv, end, why);
        }
        for tv in &mut self.tvs {
            let opened = |asked| {
                tv.next_opening(asked, &now.zone)
                    .is_some_and(|at| at <= now.at)
            };
            if tv
                .question
                .as_ref()
                .is_some_and(|q| tv.is_open(now) || opened(q.asked))
            {
                tv.question = None;
            }
        }
    }

    /// Turns a TV on for the parents or a child, in place of whoever was watching.
    pub fn start(
        &mut self,
        tv: Uuid,
        watcher: Watcher,
        id: Uuid,
        now: &Now,
    ) -> Result<(), Refusal> {
        self.settle(now);
        let set = self.tv(tv)?;
        if let Some(until) = set.closes(now.at, &now.zone) {
            return Err(Refusal::TvOpen {
                until: now.when(until),
            });
        }
        let tv_opens = set.next_opening(now.at, &now.zone);
        let mut hours_end = None;
        if let Watcher::Child(child) = watcher {
            match self
                .tvs
                .iter()
                .find(|t| t.session.as_ref().is_some_and(|s| s.watcher == watcher))
            {
                Some(on) if on.id == tv => return Ok(()),
                Some(_) => return Err(Refusal::AlreadyWatching),
                None => {}
            }
            let viewer = self
                .viewers
                .iter()
                .find(|v| v.child == child)
                .ok_or(Refusal::NotFound)?;
            if viewer.bank.left() <= EARLY_CUT {
                return Err(Refusal::NoTvTime);
            }
            hours_end = match viewer.hours.map(|hours| hours.status(now)) {
                Some(HoursNow::Closed { opens }) => {
                    return Err(Refusal::OutsideHours {
                        opens: now.when(opens),
                    });
                }
                Some(HoursNow::Open { closes }) if closes - now.at <= EARLY_CUT => {
                    return Err(Refusal::NoTvTime);
                }
                Some(HoursNow::Open { closes }) => Some(closes),
                None => None,
            };
            if self.house_silent(now) {
                return Err(Refusal::HouseSilent);
            }
        }
        self.end_session(tv, now.at, Why::ParentEnded);
        let set = self.tv_mut(tv)?;
        set.question = None;
        set.session = Some(Session {
            id,
            watcher,
            started: now.at,
            hours_end,
            tv_opens,
            charged: 0,
        });
        Ok(())
    }

    /// A child starts their own time from their own iPad: only on a TV that is asking.
    pub fn start_own(&mut self, tv: Uuid, child: Uuid, id: Uuid, now: &Now) -> Result<(), Refusal> {
        self.settle(now);
        let set = self.tv(tv)?;
        if set.session.is_some() {
            return Err(Refusal::TvOn);
        }
        if set.question.is_none() {
            return Err(Refusal::NotAsking);
        }
        self.start(tv, Watcher::Child(child), id, now)
    }

    /// Answers "Who's watching?", with nobody for "Not now". The first answer wins.
    pub fn answer(
        &mut self,
        question: Uuid,
        watcher: Option<Watcher>,
        session: Uuid,
        now: &Now,
    ) -> Result<(), Refusal> {
        self.settle(now);
        let asks = |tv: &&mut Tv| tv.question.as_ref().is_some_and(|q| q.id == question);
        let tv = self
            .tvs
            .iter_mut()
            .find(asks)
            .ok_or(Refusal::AlreadyAnswered)?;
        let Some(watcher) = watcher else {
            tv.question = None;
            return Ok(());
        };
        let tv = tv.id;
        self.start(tv, watcher, session, now)
    }

    /// Ends the session on a TV, if there is one. Do it before archiving the child who is watching.
    pub fn stop(&mut self, tv: Uuid, why: Why, now: &Now) -> Result<(), Refusal> {
        self.settle(now);
        self.tv(tv)?;
        self.end_session(tv, now.at, why);
        Ok(())
    }

    /// Asks the parents "Who's watching?".
    pub fn ask(&mut self, tv: Uuid, question: Uuid, now: &Now) -> Result<Asked, Refusal> {
        self.settle(now);
        let tv = self.tv_mut(tv)?;
        if tv.session.is_some() || tv.is_open(now) {
            return Ok(Asked::On);
        }
        match &mut tv.question {
            Some(waiting) if now.at - waiting.asked < REMIND_AFTER => Ok(Asked::Waiting),
            Some(waiting) => {
                waiting.asked = now.at;
                Ok(Asked::Reminded)
            }
            None => {
                tv.question = Some(Question {
                    id: question,
                    asked: now.at,
                });
                Ok(Asked::New)
            }
        }
    }

    /// The house says a TV was turned on or off. Off ends its session, so paid time stops. On asks
    /// who is watching, unless the TV was on already. Returns what was asked, if anything.
    pub fn report_power(
        &mut self,
        tv: Uuid,
        power: Power,
        question: Uuid,
        now: &Now,
    ) -> Result<Option<Asked>, Refusal> {
        self.settle(now);
        let set = self.tv_mut(tv)?;
        let before = std::mem::replace(&mut set.power, power);
        match power {
            Power::Off => {
                set.question = None;
                self.end_session(tv, now.at, Why::TvOff);
                Ok(None)
            }
            Power::On if before != Power::On && set.question.is_none() => {
                self.ask(tv, question, now).map(Some)
            }
            Power::On | Power::Unknown => Ok(None),
        }
    }

    /// A parent opens a TV. That ends its session and its question.
    pub fn open(&mut self, tv: Uuid, how_long: OpenFor, now: &Now) -> Result<(), Refusal> {
        self.stop(tv, Why::ParentOpened, now)?;
        let tomorrow = add_days(now.today(), 1);
        let set = self.tv_mut(tv)?;
        set.question = None;
        set.open_until = Some(match how_long {
            OpenFor::Hour => now.at + 60 * 60,
            OpenFor::TwoHours => now.at + 2 * 60 * 60,
            OpenFor::AllDay => start_of(tomorrow, &now.zone),
        });
        Ok(())
    }

    /// Keeps a TV that a parent opened open for an hour more.
    pub fn keep_open(&mut self, tv: Uuid, now: &Now) -> Result<(), Refusal> {
        let set = self.tv_mut(tv)?;
        let until = set
            .open_until
            .filter(|until| *until > now.at)
            .ok_or(Refusal::NotOpen)?;
        let later = until + 60 * 60;
        if later - now.at > OPEN_MAX {
            return Err(Refusal::OpenLimit);
        }
        set.open_until = Some(later);
        Ok(())
    }

    /// Closes a TV that a parent opened. Its open hours stay.
    pub fn close(&mut self, tv: Uuid) -> Result<(), Refusal> {
        self.tv_mut(tv)?.open_until = None;
        Ok(())
    }

    /// Changes a TV's open hours. If they are on right now, a session ends now, and the child pays for
    /// all of it: those hours weren't there while they watched.
    pub fn set_open_hours(
        &mut self,
        tv: Uuid,
        hours: Option<OpenHours>,
        now: &Now,
    ) -> Result<(), Refusal> {
        self.settle(now);
        let set = self.tv_mut(tv)?;
        set.open_hours = hours;
        let opens = set.next_opening(now.at, &now.zone);
        if let Some(session) = &mut set.session {
            session.tv_opens = opens;
        }
        if set.is_open(now) {
            self.end_session(tv, now.at, Why::OpenHours);
            self.settle(now);
        }
        Ok(())
    }

    /// A child's TV time, with a session that is running charged up to now. Use it to add time, to
    /// redeem or cancel a reward, or to take a gift back. Call `settle` after: a session that is left
    /// with no time ends then.
    pub fn bank(&mut self, child: Uuid, now: &Now) -> Result<&mut Bank, Refusal> {
        self.settle(now);
        let Self { tvs, viewers, .. } = self;
        let viewer = viewers
            .iter_mut()
            .find(|v| v.child == child)
            .ok_or(Refusal::NotFound)?;
        let mut sessions = tvs.iter_mut().filter_map(|tv| tv.session.as_mut());
        if let Some(session) = sessions.find(|s| s.watcher == Watcher::Child(child)) {
            charge(session, &mut viewer.bank, now.at);
        }
        Ok(&mut viewer.bank)
    }

    /// Ends a TV's session at a moment that isn't after its planned end.
    fn end_session(&mut self, tv: Uuid, at: Moment, why: Why) {
        let Self {
            tvs,
            viewers,
            ended,
            ..
        } = self;
        let Some(tv) = tvs.iter_mut().find(|t| t.id == tv) else {
            return;
        };
        let Some(mut session) = tv.session.take() else {
            return;
        };
        if let Watcher::Child(child) = session.watcher
            && let Some(viewer) = viewers.iter_mut().find(|v| v.child == child)
        {
            charge(&mut session, &mut viewer.bank, at);
        }
        ended.push(Ended {
            tv: tv.id,
            session,
            at,
            why,
        });
    }

    fn tv(&self, id: Uuid) -> Result<&Tv, Refusal> {
        self.tvs
            .iter()
            .find(|tv| tv.id == id)
            .ok_or(Refusal::NotFound)
    }

    fn tv_mut(&mut self, id: Uuid) -> Result<&mut Tv, Refusal> {
        self.tvs
            .iter_mut()
            .find(|tv| tv.id == id)
            .ok_or(Refusal::NotFound)
    }
}

/// Uses a session's seconds up to a moment that weren't used yet.
fn charge(session: &mut Session, bank: &mut Bank, at: Moment) {
    let owed = at - session.started - session.charged;
    session.charged += bank
        .take(owed, None)
        .iter()
        .map(|taken| taken.seconds)
        .sum::<i64>();
}
