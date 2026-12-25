//! Banked time: seconds a child was given or bought, and hasn't used. iPad time and TV time are two
//! banks with the same rules.

use uuid::Uuid;

use crate::Refusal;

/// The most one credit may hold: a day.
pub const MAX_CREDIT: i64 = 24 * 60 * 60;

/// Time from one gift or one reward.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Credit {
    pub id: Uuid,
    /// The reward it was bought with. None for a parent's gift.
    pub redemption: Option<Uuid>,
    pub seconds: i64,
    /// Never more than `seconds`.
    pub used: i64,
    /// Canceled, or taken back by a parent: the unused rest is gone, and no time comes back to it.
    pub closed: bool,
}

impl Credit {
    pub fn left(&self) -> i64 {
        if self.closed {
            0
        } else {
            self.seconds - self.used
        }
    }
}

/// One child's banked time on one kind of screen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Bank {
    /// Oldest first: they are used in this order. The caller may leave out credits with nothing left,
    /// except the one a change names and those that iPad time still to run came from.
    pub credits: Vec<Credit>,
}

/// Seconds used from one credit.
pub(crate) struct Taken {
    pub credit: Uuid,
    pub seconds: i64,
}

impl Bank {
    pub fn left(&self) -> i64 {
        self.credits.iter().map(Credit::left).sum()
    }

    /// Banks time.
    pub fn add(&mut self, id: Uuid, redemption: Option<Uuid>, seconds: i64) -> Result<(), Refusal> {
        if !(1..=MAX_CREDIT).contains(&seconds) {
            return Err(Refusal::InvalidAmount);
        }
        if self.credits.iter().any(|c| c.id == id) {
            return Err(Refusal::AlreadyDone);
        }
        self.credits.push(Credit {
            id,
            redemption,
            seconds,
            used: 0,
            closed: false,
        });
        Ok(())
    }

    /// A parent takes back the unused rest of a gift. Returns the seconds that went. The bank is from
    /// `Ipad::bank_to_close` or `Tvs::bank`.
    pub fn take_back(&mut self, id: Uuid) -> Result<i64, Refusal> {
        let credit = self
            .credits
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or(Refusal::NotFound)?;
        if credit.redemption.is_some() {
            return Err(Refusal::CancelTheReward);
        }
        let left = credit.left();
        if left == 0 {
            return Err(Refusal::NothingLeft);
        }
        credit.closed = true;
        Ok(left)
    }

    /// Cancels time bought for `cost` points. Returns the points to give back: all of them when none
    /// of the time was used, otherwise the unused share, rounded down.
    pub(crate) fn cancel(&mut self, redemption: Uuid, cost: i64) -> Result<i64, Refusal> {
        let mut credits = self.credits.iter_mut();
        let credit = credits
            .find(|c| c.redemption == Some(redemption))
            .ok_or(Refusal::NoCredit)?;
        let left = credit.left();
        if left == 0 {
            return Err(Refusal::AlreadyUsed);
        }
        credit.closed = true;
        Ok(cost * left / credit.seconds)
    }

    /// Uses up to `seconds`, from `first` if it is given and then the oldest credit on.
    pub(crate) fn take(&mut self, seconds: i64, first: Option<Uuid>) -> Vec<Taken> {
        let mut wanted = seconds;
        let mut taken = Vec::new();
        let (named, others): (Vec<_>, Vec<_>) =
            self.credits.iter_mut().partition(|c| first == Some(c.id));
        for credit in named.into_iter().chain(others) {
            let seconds = wanted.min(credit.left());
            if seconds > 0 {
                credit.used += seconds;
                wanted -= seconds;
                taken.push(Taken {
                    credit: credit.id,
                    seconds,
                });
            }
        }
        taken
    }

    /// Puts unused seconds back into the credit they came from. Returns how many went back.
    pub(crate) fn put_back(&mut self, id: Uuid, seconds: i64) -> Result<i64, Refusal> {
        let credit = self
            .credits
            .iter_mut()
            .find(|c| c.id == id)
            .ok_or(Refusal::NotFound)?;
        let back = if credit.closed {
            0
        } else {
            seconds.min(credit.used)
        };
        credit.used -= back;
        Ok(back)
    }
}
