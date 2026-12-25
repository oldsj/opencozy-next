//! Every reason to say no.

use std::fmt;

/// Why a change was refused: a code for the apps, and words that a parent or a child can be shown.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    NotFound,
    /// A change that was already made, sent again.
    AlreadyDone,
    AlreadyDecided,
    // Points
    InvalidAmount,
    NotEnoughPoints,
    PointsSpent,
    RefundTooBig,
    // Chores and routines. `day` is "Monday, December 21".
    NotYet {
        day: String,
    },
    TooLate {
        day: String,
    },
    BeforeFirstDay {
        day: String,
    },
    NotOnList {
        day: String,
    },
    AlreadyUndone,
    // Rewards
    RewardUnavailable,
    NotApproved,
    NotCancelable,
    AlreadyUsed,
    NoCredit,
    // iPad time and TV time
    InvalidHours,
    CancelTheReward,
    NothingLeft,
    NothingBanked,
    NothingToEnd,
    WaitingForIpad {
        until: String,
    },
    OutsideHours {
        opens: String,
    },
    HoursFull {
        until: String,
    },
    AskedTooSoon,
    AlreadyUntil {
        until: String,
    },
    // TVs
    InvalidOpenHours,
    TvOpen {
        until: String,
    },
    TvOn,
    NotAsking,
    AlreadyAnswered,
    AlreadyWatching,
    NoTvTime,
    NotOpen,
    OpenLimit,
    HouseSilent,
}

impl Refusal {
    /// The stable code. Those the Go server has too are the same.
    pub fn code(&self) -> &'static str {
        self.code_and_words().0
    }

    fn code_and_words(&self) -> (&'static str, String) {
        match self {
            Self::NotFound => ("not_found", "Not found.".into()),
            Self::AlreadyDone => ("already_done", "That's already done.".into()),
            Self::AlreadyDecided => (
                "already_decided",
                "Someone already decided this one.".into(),
            ),
            Self::InvalidAmount => ("invalid_amount", "That amount isn't possible.".into()),
            Self::NotEnoughPoints => (
                "not_enough_points",
                "Not enough points for that yet.".into(),
            ),
            Self::PointsSpent => (
                "points_spent",
                "Those points are already spent, so they can't be taken back.".into(),
            ),
            Self::RefundTooBig => ("refund_too_big", "That is more than was spent.".into()),
            Self::NotYet { day } => ("not_yet", format!("{day} hasn't started yet.")),
            Self::TooLate { day } => (
                "too_late",
                format!("That was for {day}. Only today and the two days before still count."),
            ),
            Self::BeforeFirstDay { day } => (
                "before_first_day",
                format!(
                    "That was for {day}, before this household's first day here, so it can't count."
                ),
            ),
            Self::NotOnList { day } => {
                ("not_on_list", format!("That isn't on the list for {day}."))
            }
            Self::AlreadyUndone => ("already_reversed", "That was already undone.".into()),
            Self::RewardUnavailable => (
                "reward_unavailable",
                "That reward isn't available right now.".into(),
            ),
            Self::NotApproved => (
                "not_approved",
                "Only an approved reward can be marked as given.".into(),
            ),
            Self::NotCancelable => (
                "not_cancellable",
                "Only an approved reward, or screen time that isn't used up, can be canceled."
                    .into(),
            ),
            Self::AlreadyUsed => (
                "already_used",
                "That time has already been used, so there's nothing to refund.".into(),
            ),
            Self::NoCredit => (
                "no_credit",
                "There's no record of how much of this time was used, so it can't be canceled."
                    .into(),
            ),
            Self::InvalidHours => (
                "invalid_hours",
                "Allowed hours must end after they start, on the same day.".into(),
            ),
            Self::CancelTheReward => (
                "cancel_the_reward",
                "This time was bought with points. Cancel the reward to return them.".into(),
            ),
            Self::NothingLeft => ("nothing_left", "This time has all been used.".into()),
            Self::NothingBanked => ("nothing_banked", "No iPad time left to use.".into()),
            Self::NothingToEnd => ("nothing_to_end", "There's no iPad time to end.".into()),
            Self::WaitingForIpad { until } => (
                "waiting_for_ipad",
                format!(
                    "The iPad hasn't said yet that it locked. Try again once it has, or after {until}."
                ),
            ),
            Self::OutsideHours { opens } => {
                ("outside_hours", format!("Screen time starts at {opens}."))
            }
            Self::HoursFull { until } => (
                "hours_full",
                format!("There's already screen time until {until}, when screen time ends today."),
            ),
            Self::AskedTooSoon => (
                "asked_too_soon",
                "A parent just said no. You can ask again in a few minutes.".into(),
            ),
            Self::AlreadyUntil { until } => (
                "already_until",
                format!("There's already iPad time until {until}."),
            ),
            Self::InvalidOpenHours => (
                "invalid_open_hours",
                "Open hours start and end at different times.".into(),
            ),
            Self::TvOpen { until } => (
                "tv_open",
                format!("That TV is open until {until}, so nobody needs to turn it on."),
            ),
            Self::TvOn => ("tv_on", "Someone already answered: that TV is on.".into()),
            Self::NotAsking => (
                "not_asking",
                "That TV isn't asking who's watching. Turn it on first.".into(),
            ),
            Self::AlreadyAnswered => (
                "already_answered",
                "Someone already answered, or the TV was turned off.".into(),
            ),
            Self::AlreadyWatching => (
                "already_watching",
                "They're already watching another TV.".into(),
            ),
            Self::NoTvTime => (
                "no_tv_time",
                "Not enough TV time left. It takes more than a minute to start.".into(),
            ),
            Self::NotOpen => ("not_open", "That TV isn't open. Open it first.".into()),
            Self::OpenLimit => (
                "open_limit",
                "A TV can be open at most 24 hours ahead.".into(),
            ),
            Self::HouseSilent => (
                "house_silent",
                "The TVs can't be reached right now, so TV time can't start.".into(),
            ),
        }
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.code_and_words().1)
    }
}

impl std::error::Error for Refusal {}
