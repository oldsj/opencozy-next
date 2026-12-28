//! A child's iPad time. Nothing runs until banked time is started. Starting it makes unlock windows,
//! back to back after any that are still to run, and the iPad stays unlocked until the last one ends.
//!
//! Time that has started runs to the end the iPad was told, also when it is offline since. Only a
//! parent can end it early, and an offline iPad hears that once it is back.
//!
//! So ending early takes two steps. The parent ends it (`end_early`): the windows are "ending", and
//! nothing is banked. Once the iPad won't be open for them any more it says so (`locked`), and what
//! is left at that moment can go back to the bank. If it never does, the time runs out as planned and
//! nothing comes back, because the iPad may have been open all along. Queued windows wait too: an
//! offline iPad stays open through them. No new time starts meanwhile, so everything behind a window
//! that is ending is ending as well.
//!
//! A child starts time only within their allowed hours, and only up to their end. A parent isn't
//! limited by them. Used time never comes back, except when a parent ends it early and says so.

use uuid::Uuid;

use crate::bank::Bank;
use crate::day::{AllowedHours, HoursNow, all_day_end};
use crate::{Asked, By, HOUSE_SECONDS, Moment, Now, REMIND_AFTER, Refusal};

/// How long a child waits after a no before asking again.
pub const ASK_AGAIN_AFTER: i64 = 5 * 60;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ipad {
    /// None: any time.
    pub hours: Option<AllowedHours>,
    pub bank: Bank,
    /// The windows still to run, in order. The caller may leave out those that are over.
    pub windows: Vec<Unlock>,
}

/// A window the iPad is unlocked for. Its seconds are already used from its credit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Unlock {
    pub id: Uuid,
    pub credit: Uuid,
    pub starts: Moment,
    /// Moves only when a parent ended it early and the iPad has locked. The same as `starts` when it
    /// never ran.
    pub ends: Moment,
    /// A parent ended it early, and what they want with the rest. It stays set once that is done.
    pub ending: Option<Rest>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rest {
    /// Back to the bank.
    PutBack,
    Gone,
}

/// What starting time did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Started {
    pub starts: Moment,
    pub ends: Moment,
    /// Allowed hours cut it short. The rest is still banked.
    pub cut_short: bool,
}

/// What a parent ends early.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    /// Everything: the iPad locks now.
    Now,
    /// Only what is queued behind the window that is running.
    Queued,
}

/// Time a parent ended early while the iPad hasn't said yet that it locked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Waiting {
    /// The first window that is ending. The iPad is told this ID, and names it once it has locked.
    pub window: Uuid,
    /// When the last of that time runs out. If the iPad says nothing until then, nothing is put back.
    pub until: Moment,
    /// The seconds that would be put back if the iPad answered now.
    pub put_back: i64,
}

/// What ending time early did once the iPad had locked, in seconds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Ended {
    pub cut: i64,
    /// How many of those are banked again. The rest is gone.
    pub put_back: i64,
}

impl Ipad {
    /// Starts up to `seconds` of banked time, or what is left when that is less. `new_id` makes an ID
    /// for each window: there is one for every credit the time comes from.
    pub fn start(
        &mut self,
        seconds: i64,
        by: By,
        now: &Now,
        new_id: impl FnMut() -> Uuid,
    ) -> Result<Started, Refusal> {
        let limit = match (by, self.hours) {
            (By::Parent, _) | (By::Child, None) => None,
            (By::Child, Some(hours)) => match hours.status(now) {
                HoursNow::Open { closes } => Some(closes),
                HoursNow::Closed { opens } => {
                    return Err(Refusal::OutsideHours {
                        opens: now.when(opens),
                    });
                }
            },
        };
        self.run(seconds, None, limit, now, new_id)
    }

    /// A parent gives time that starts at once, after anything that is still to run. It leaves the
    /// child's own bank alone.
    pub fn give_and_start(
        &mut self,
        credit: Uuid,
        seconds: i64,
        now: &Now,
        new_id: impl FnMut() -> Uuid,
    ) -> Result<Started, Refusal> {
        self.bank.add(credit, None, seconds)?;
        self.run(seconds, Some(credit), None, now, new_id)
    }

    fn run(
        &mut self,
        seconds: i64,
        first: Option<Uuid>,
        limit: Option<Moment>,
        now: &Now,
        mut new_id: impl FnMut() -> Uuid,
    ) -> Result<Started, Refusal> {
        if seconds <= 0 {
            return Err(Refusal::InvalidAmount);
        }
        let wanted = seconds.min(self.bank.left());
        if wanted == 0 {
            return Err(Refusal::NothingBanked);
        }
        let starts = self.queue_end(now)?;
        let room = limit.map_or(wanted, |limit| limit - starts);
        if room <= 0 {
            return Err(Refusal::HoursFull {
                until: now.when(starts),
            });
        }
        let mut ends = starts;
        for taken in self.bank.take(wanted.min(room), first) {
            let from = ends;
            ends = from + taken.seconds;
            self.windows.push(Unlock {
                id: new_id(),
                credit: taken.credit,
                starts: from,
                ends,
                ending: None,
            });
        }
        Ok(Started {
            starts,
            ends,
            cut_short: room < wanted,
        })
    }

    /// A parent ends time early. Nothing is banked until the iPad has locked. A window that is ending
    /// already keeps its first `put_back`, so it makes no difference whether the iPad answered in
    /// between. A child without an iPad has none to wait for: call `locked` right after.
    pub fn end_early(&mut self, what: End, put_back: bool, now: &Now) -> Result<Waiting, Refusal> {
        let rest = if put_back { Rest::PutBack } else { Rest::Gone };
        for window in self.windows.iter_mut().filter(|w| w.is_to_run(now)) {
            if what == End::Now || window.starts > now.at {
                window.ending.get_or_insert(rest);
            }
        }
        self.waiting(now).ok_or(Refusal::NothingToEnd)
    }

    /// The iPad says that it won't be open any more for a window that is ending, nor for those behind
    /// it. They end now, by the server's clock, and unused seconds that a parent wanted back go to
    /// the bank, except to a reward that was canceled or a gift that was taken back.
    ///
    /// It is a report, not a wish: about a window that is over, unknown or not ending, it changes
    /// nothing. `waiting` names the next one, if any. When the child has more than one iPad, call it
    /// once the last of them has said so.
    pub fn locked(&mut self, window: Uuid, now: &Now) -> Result<Ended, Refusal> {
        let mut done = Ended::default();
        let to_run = self.windows.iter_mut().filter(|w| w.is_to_run(now));
        for window in to_run.skip_while(|w| w.id != window) {
            let Some(rest) = window.ending else { break };
            let unused = window.unused(now);
            window.ends = window.ends + -unused;
            done.cut += unused;
            if rest == Rest::PutBack {
                done.put_back += self.bank.put_back(window.credit, unused)?;
            }
        }
        Ok(done)
    }

    /// What a parent ended early while the iPad hasn't locked. A parent sees "Waiting for the iPad to
    /// lock", the iPad gets the window, and the child sees what will come back.
    pub fn waiting(&self, now: &Now) -> Option<Waiting> {
        let to_run = self.windows.iter().filter(|w| w.is_to_run(now));
        let ending: Vec<_> = to_run.filter(|w| w.ending.is_some()).collect();
        let open = |id| self.bank.credits.iter().any(|c| c.id == id && !c.closed);
        let back = ending
            .iter()
            .filter(|w| w.ending == Some(Rest::PutBack) && open(w.credit));
        Some(Waiting {
            window: ending.first()?.id,
            until: ending.last()?.ends,
            put_back: back.map(|w| w.unused(now)).sum(),
        })
    }

    /// The bank, to cancel the reward a credit was bought with or to take a gift back. Refused while
    /// time from that credit may still come back: only the iPad can tell how much of it was used.
    pub fn bank_to_close(&mut self, credit: Uuid, now: &Now) -> Result<&mut Bank, Refusal> {
        let comes_back = |w: &Unlock| w.credit == credit && w.ending == Some(Rest::PutBack);
        let mut to_run = self.windows.iter().filter(|w| w.is_to_run(now));
        if to_run.any(comes_back) {
            self.not_waiting(now)?;
        }
        Ok(&mut self.bank)
    }

    /// When the iPad locks: the end of the windows that run back to back from now. None while it is
    /// locked, or should be because a parent ended the time. This is what the iPad is told, with no
    /// shorter limit.
    pub fn unlocked_until(&self, now: &Now) -> Option<Moment> {
        let mut until = None;
        for window in self.windows.iter().filter(|w| w.ending.is_none()) {
            let from = until.unwrap_or(now.at);
            if window.starts <= from && window.ends > from {
                until = Some(window.ends);
            }
        }
        until
    }

    /// The seconds that were started and can still be used or come back. What a parent ended for good isn't among them.
    pub fn started(&self, now: &Now) -> i64 {
        let to_run = self.windows.iter().filter(|w| w.is_to_run(now));
        let left = to_run.filter(|w| w.ending != Some(Rest::Gone));
        left.map(|w| w.unused(now)).sum()
    }

    /// For how many seconds the house may let this child's game sites through. 0 is no, also as soon
    /// as a parent ends the time: the house hears that by itself.
    pub fn games_seconds(&self, now: &Now) -> i64 {
        self.unlocked_until(now)
            .map_or(0, |until| (until - now.at).min(HOUSE_SECONDS))
    }

    /// When new time would start: after everything that is still to run. Refused while time is ending:
    /// an iPad that hasn't heard of that is still open, and wouldn't hear of the new time either.
    fn queue_end(&self, now: &Now) -> Result<Moment, Refusal> {
        self.not_waiting(now)?;
        let to_run = self.windows.iter().filter(|w| w.is_to_run(now));
        Ok(to_run.map(|w| w.ends).fold(now.at, Moment::max))
    }

    fn not_waiting(&self, now: &Now) -> Result<(), Refusal> {
        match self.waiting(now) {
            Some(waiting) => Err(Refusal::WaitingForIpad {
                until: now.when(waiting.until),
            }),
            None => Ok(()),
        }
    }
}

impl Unlock {
    fn is_to_run(&self, now: &Now) -> bool {
        self.ends > self.starts && self.ends > now.at
    }

    /// The seconds still to run.
    fn unused(&self, now: &Now) -> i64 {
        self.ends - now.at.max(self.starts)
    }
}

/// A child's "Ask for more time", which they can send at any hour. A parent answers it once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimeRequest {
    pub id: Uuid,
    /// The last time they asked.
    pub asked: Moment,
    pub answer: Option<Answered>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Answered {
    pub at: Moment,
    pub choice: Choice,
    /// When the time given ends.
    pub until: Option<Moment>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    HalfHour,
    Hour,
    /// Until today's allowed hours end, or midnight when there are none or they are over.
    AllDay,
    No,
}

impl TimeRequest {
    /// A child asks. `last` is their latest request; one that still waits is asked again, not doubled.
    pub fn ask(last: Option<Self>, id: Uuid, now: &Now) -> Result<(Self, Asked), Refusal> {
        let new = Self {
            id,
            asked: now.at,
            answer: None,
        };
        let Some(mut last) = last else {
            return Ok((new, Asked::New));
        };
        match last.answer {
            None if now.at - last.asked < REMIND_AFTER => Ok((last, Asked::Waiting)),
            None => {
                last.asked = now.at;
                Ok((last, Asked::Reminded))
            }
            Some(no) if no.choice == Choice::No && now.at - no.at < ASK_AGAIN_AFTER => {
                Err(Refusal::AskedTooSoon)
            }
            Some(_) => Ok((new, Asked::New)),
        }
    }

    /// A parent answers. A yes is a gift that starts at once.
    pub fn answer(
        &mut self,
        choice: Choice,
        ipad: &mut Ipad,
        credit: Uuid,
        now: &Now,
        new_id: impl FnMut() -> Uuid,
    ) -> Result<(), Refusal> {
        if self.answer.is_some() {
            return Err(Refusal::AlreadyDecided);
        }
        let seconds = match choice {
            Choice::No => 0,
            Choice::HalfHour => 30 * 60,
            Choice::Hour => 60 * 60,
            Choice::AllDay => {
                let starts = ipad.queue_end(now)?;
                let seconds = all_day_end(ipad.hours.as_ref(), now) - starts;
                if seconds <= 0 {
                    return Err(Refusal::AlreadyUntil {
                        until: now.when(starts),
                    });
                }
                seconds.min(crate::bank::MAX_CREDIT)
            }
        };
        let until = if seconds > 0 {
            Some(ipad.give_and_start(credit, seconds, now, new_id)?.ends)
        } else {
            None
        };
        self.answer = Some(Answered {
            at: now.at,
            choice,
            until,
        });
        Ok(())
    }
}
