//! A child's points. Every change is a new entry, never an edit, and the balance is the sum of the
//! entries. No change takes it below zero.

use uuid::Uuid;

use crate::Refusal;

/// The most points one entry may move.
pub const MAX_POINTS: i64 = 1_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Points for a source, such as a chore on one day. At most one award for a source stands.
    Award,
    /// Takes back an award, all of it. The source can then be awarded again.
    Reversal,
    /// Points spent on a source: a reward someone asked for.
    Spend,
    /// Gives back part or all of what was spent.
    Refund,
    /// A parent putting the balance right, up or down. It is its own source.
    Correction,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub id: Uuid,
    pub child: Uuid,
    pub kind: Kind,
    /// What it adds to the balance. Below zero for a reversal or a spend.
    pub points: i64,
    pub source: Uuid,
    /// The award a reversal takes back, or the spend a refund returns.
    pub undoes: Option<Uuid>,
}

/// One child's points, for a change about one source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Points {
    pub child: Uuid,
    /// The sum of all the child's entries.
    pub balance: i64,
    /// Every entry for the source, whichever child it was for. A change adds to these. That an ID is
    /// used for only one source is for the caller to hold, with a unique key.
    pub entries: Vec<Entry>,
}

impl Points {
    /// Pays a source, once.
    pub fn award(&mut self, id: Uuid, source: Uuid, points: i64) -> Result<(), Refusal> {
        possible(points)?;
        if self.standing_award(source).is_some() {
            return Err(Refusal::AlreadyDone);
        }
        self.add(id, Kind::Award, points, source, None)
    }

    /// Takes back the award that stands for a source. Refused when the points are already spent.
    pub fn reverse(&mut self, id: Uuid, source: Uuid) -> Result<(), Refusal> {
        let award = self.standing_award(source).ok_or(Refusal::AlreadyUndone)?;
        let (award, child, points) = (award.id, award.child, award.points);
        if child != self.child {
            return Err(Refusal::NotFound);
        }
        if self.balance < points {
            return Err(Refusal::PointsSpent);
        }
        self.add(id, Kind::Reversal, -points, source, Some(award))
    }

    /// Spends points on a source, once.
    pub fn spend(&mut self, id: Uuid, source: Uuid, points: i64) -> Result<(), Refusal> {
        possible(points)?;
        if self.spent_on(source).is_some() {
            return Err(Refusal::AlreadyDone);
        }
        self.add(id, Kind::Spend, -points, source, None)
    }

    /// Gives back points spent on a source. All its refunds together never exceed what it cost.
    pub fn refund(&mut self, id: Uuid, source: Uuid, points: i64) -> Result<(), Refusal> {
        possible(points)?;
        let spend = self.spent_on(source).ok_or(Refusal::NotFound)?;
        let (spend, spent) = (spend.id, -spend.points);
        let refunds = self
            .entries
            .iter()
            .filter(|e| e.kind == Kind::Refund && e.undoes == Some(spend));
        let refunded: i64 = refunds.map(|e| e.points).sum();
        if refunded + points > spent {
            return Err(Refusal::RefundTooBig);
        }
        self.add(id, Kind::Refund, points, source, Some(spend))
    }

    /// A parent's correction, up or down.
    pub fn correct(&mut self, id: Uuid, points: i64) -> Result<(), Refusal> {
        possible(points.saturating_abs())?;
        self.add(id, Kind::Correction, points, id, None)
    }

    /// The award for a source that wasn't taken back.
    pub fn standing_award(&self, source: Uuid) -> Option<&Entry> {
        let reversed = |award: &Entry| self.entries.iter().any(|e| e.undoes == Some(award.id));
        self.entries
            .iter()
            .find(|e| e.kind == Kind::Award && e.source == source && !reversed(e))
    }

    /// Whether an entry with this ID exists.
    pub fn has(&self, id: Uuid) -> bool {
        self.entries.iter().any(|e| e.id == id)
    }

    fn spent_on(&self, source: Uuid) -> Option<&Entry> {
        self.entries
            .iter()
            .find(|e| e.kind == Kind::Spend && e.source == source && e.child == self.child)
    }

    fn add(
        &mut self,
        id: Uuid,
        kind: Kind,
        points: i64,
        source: Uuid,
        undoes: Option<Uuid>,
    ) -> Result<(), Refusal> {
        if self.has(id) {
            return Err(Refusal::AlreadyDone);
        }
        let balance = self.balance + points;
        if balance < 0 {
            return Err(Refusal::NotEnoughPoints);
        }
        self.balance = balance;
        self.entries.push(Entry {
            id,
            child: self.child,
            kind,
            points,
            source,
            undoes,
        });
        Ok(())
    }
}

fn possible(points: i64) -> Result<(), Refusal> {
    if (1..=MAX_POINTS).contains(&points) {
        Ok(())
    } else {
        Err(Refusal::InvalidAmount)
    }
}
