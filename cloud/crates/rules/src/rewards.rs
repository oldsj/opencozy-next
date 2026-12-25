//! Rewards a child spends points on. The points go when someone asks. A child's request then waits for
//! a parent, and a no gives the points back. Screen time needs no approval: it is banked at once.

use uuid::Uuid;

use crate::bank::Bank;
use crate::points::Points;
use crate::{By, Refusal};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Screen {
    Ipad,
    Tv,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ScreenTime {
    pub screen: Screen,
    pub seconds: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reward {
    pub id: Uuid,
    pub cost: i64,
    /// False while a parent hides it.
    pub available: bool,
    /// The time it buys. None for anything else.
    pub time: Option<ScreenTime>,
}

/// A reward a child asked for, as it was then. Its ID is also the source of its points, and the ID of
/// the credit it bought.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Redemption {
    pub id: Uuid,
    pub reward: Uuid,
    pub child: Uuid,
    pub cost: i64,
    pub time: Option<ScreenTime>,
    pub state: State,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Waiting for a parent: this is what the inbox shows.
    Waiting,
    Approved,
    Rejected,
    Given,
    Canceled,
}

/// Spends a child's points on a reward. `bank` is the child's for the reward's screen (for a TV, from
/// `Tvs::bank`). A reward that isn't screen time leaves it alone.
pub fn redeem(
    reward: &Reward,
    id: Uuid,
    by: By,
    points: &mut Points,
    bank: &mut Bank,
) -> Result<Redemption, Refusal> {
    if !reward.available {
        return Err(Refusal::RewardUnavailable);
    }
    points.spend(id, id, reward.cost)?;
    let state = match (reward.time, by) {
        (Some(time), _) => {
            bank.add(id, Some(id), time.seconds)?;
            State::Given
        }
        (None, By::Parent) => State::Approved,
        (None, By::Child) => State::Waiting,
    };
    let (reward, cost, time) = (reward.id, reward.cost, reward.time);
    Ok(Redemption {
        id,
        reward,
        child: points.child,
        cost,
        time,
        state,
    })
}

impl Redemption {
    /// A parent says yes. The points stay spent.
    pub fn approve(&mut self) -> Result<(), Refusal> {
        self.change(State::Waiting, State::Approved, Refusal::AlreadyDecided)
    }

    /// A parent says no. The points come back.
    pub fn reject(&mut self, refund: Uuid, points: &mut Points) -> Result<(), Refusal> {
        self.change(State::Waiting, State::Rejected, Refusal::AlreadyDecided)?;
        points.refund(refund, self.id, self.cost)
    }

    /// A parent hands over an approved reward.
    pub fn give(&mut self) -> Result<(), Refusal> {
        self.change(State::Approved, State::Given, Refusal::NotApproved)
    }

    /// A parent cancels a reward that wasn't handed over, and all its points come back. Or they
    /// cancel screen time: the unused rest goes, and its share of the points comes back, rounded
    /// down. `bank` is the child's for the reward's screen, from `Ipad::bank_to_close` or
    /// `Tvs::bank`. Returns the points that came back.
    pub fn cancel(
        &mut self,
        refund: Uuid,
        points: &mut Points,
        bank: &mut Bank,
    ) -> Result<i64, Refusal> {
        let back = match (self.state, self.time) {
            (State::Approved, _) => self.cost,
            (State::Given, Some(_)) => bank.cancel(self.id, self.cost)?,
            _ => return Err(Refusal::NotCancelable),
        };
        if back > 0 {
            points.refund(refund, self.id, back)?;
        }
        self.state = State::Canceled;
        Ok(back)
    }

    fn change(&mut self, from: State, to: State, otherwise: Refusal) -> Result<(), Refusal> {
        if self.state != from {
            return Err(otherwise);
        }
        self.state = to;
        Ok(())
    }
}
