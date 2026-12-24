//! A child's iPad time. Nothing runs until banked time is started. Starting it makes unlock windows,
//! back to back after any that are still to run, and the iPad stays unlocked until the last one ends.
//!
//! Time that has started runs to the end the iPad was told, also when it is offline since. Only a
//! parent can end it early, and an offline iPad hears that once it is back.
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
    /// Moves only when a parent ends it early. The same as `starts` when it never ran.
    pub ends: Moment,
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

/// What ending time early did, in seconds.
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
        let starts = self.queue_end(now);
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
            });
        }
        Ok(Started {
            starts,
            ends,
            cut_short: room < wanted,
        })
    }

    /// A parent ends time early. With `put_back` the unused seconds go back to the bank, except to a
    /// reward that was canceled or a gift that was taken back.
    pub fn end_early(&mut self, what: End, put_back: bool, now: &Now) -> Result<Ended, Refusal> {
        let mut done = Ended::default();
        let ends_too = |w: &Unlock| what == End::Now || w.starts > now.at;
        for window in self
            .windows
            .iter_mut()
            .filter(|w| w.is_to_run(now) && ends_too(w))
        {
            let end = now.at.max(window.starts);
            let unused = window.ends - end;
            window.ends = end;
            done.cut += unused;
            if put_back {
                done.put_back += self.bank.put_back(window.credit, unused)?;
            }
        }
        if done.cut == 0 {
            Err(Refusal::NothingToEnd)
        } else {
            Ok(done)
        }
    }

    /// When the iPad locks: the end of the windows that run back to back from now. None while it is
    /// locked. This is what the iPad is told, with no shorter limit.
    pub fn unlocked_until(&self, now: &Now) -> Option<Moment> {
        let mut until = None;
        for window in &self.windows {
            let from = until.unwrap_or(now.at);
            if window.starts <= from && window.ends > from {
                until = Some(window.ends);
            }
        }
        until
    }

    /// For how many seconds the house may let this child's game sites through. 0 is no.
    pub fn games_seconds(&self, now: &Now) -> i64 {
        self.unlocked_until(now)
            .map_or(0, |until| (until - now.at).min(HOUSE_SECONDS))
    }

    /// When new time would start: after everything that is still to run.
    fn queue_end(&self, now: &Now) -> Moment {
        let to_run = self.windows.iter().filter(|w| w.is_to_run(now));
        to_run.map(|w| w.ends).fold(now.at, Moment::max)
    }
}

impl Unlock {
    fn is_to_run(&self, now: &Now) -> bool {
        self.ends > self.starts && self.ends > now.at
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
                let starts = ipad.queue_end(now);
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
