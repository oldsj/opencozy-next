// Made by `cargo xtask gen` from api/openapi.yaml. Never edit it.

use crate::limits::*;
use jiff::{Timestamp, civil::Date};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Adult {
    pub email: String,
    pub id: Uuid,
    pub name: String,
    /// Whether this is the one who asks
    pub you: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct AdultEdit {
    /// Of their Google account
    pub email: String,
    pub name: String,
}

limited!(AdultEdit);
impl Limits for AdultEdit {
    fn check(&self) -> Result<(), Invalid> {
        length("email", &self.email, 0, 254)?;
        pattern("email", &self.email, "^[^@\\s]+@[^@\\s]+$")?;
        length("name", &self.name, 1, 40)?;
        pattern("name", &self.name, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AllowedHours {
    #[serde(rename = "schoolNight")]
    pub school_night: HoursWindow,
    pub weekend: HoursWindow,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AnswerInboxItemAnswer {
    pub id: Uuid,
    pub state: AnswerInboxItemAnswerState,
    #[serde(rename = "timeRequest")]
    pub time_request: TimeRequest,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AnswerInboxItemAnswerState {
    #[serde(rename = "approved")]
    Approved,
    #[serde(rename = "rejected")]
    Rejected,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AnswerInboxItemBody {
    pub choice: TimeChoice,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApproveInboxItemBody {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AskForTimeBody {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct AssignChildren {
    pub children: Vec<Uuid>,
    pub scope: AssignChildrenScope,
}

limited!(AssignChildren);
impl Limits for AssignChildren {
    fn check(&self) -> Result<(), Invalid> {
        count("children", &self.children, 0, 50)?;
        unique("children", &self.children)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AssignChildrenScope {
    #[serde(rename = "series")]
    Series,
    #[serde(rename = "occurrence")]
    Occurrence,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AwardRule {
    #[serde(rename = "activityKey")]
    pub activity_key: String,
    pub archived: bool,
    /// The most points the rule gives one child in a household day
    #[serde(rename = "dailyLimit")]
    pub daily_limit: i64,
    pub id: Uuid,
    pub points: i64,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct AwardRuleEdit {
    #[serde(rename = "activityKey")]
    pub activity_key: String,
    pub archived: bool,
    #[serde(rename = "dailyLimit")]
    pub daily_limit: i64,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub points: i64,
}

limited!(AwardRuleEdit);
impl Limits for AwardRuleEdit {
    fn check(&self) -> Result<(), Invalid> {
        length("activityKey", &self.activity_key, 1, 160)?;
        pattern("activityKey", &self.activity_key, "^\\S(.*\\S)?$")?;
        whole("dailyLimit", &self.daily_limit, 1, 1000000)?;
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        whole("points", &self.points, 1, 1000000)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct CalendarEdit {
    pub color: ProfileColor,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub name: String,
    #[serde(rename = "showOnDisplay")]
    pub show_on_display: bool,
}

limited!(CalendarEdit);
impl Limits for CalendarEdit {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        length("name", &self.name, 1, 80)?;
        Ok(())
    }
}

/// `house_silent`: the house sent nothing for 3 hours (its calendars only)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CalendarErrorCode {
    #[serde(rename = "timeout")]
    Timeout,
    #[serde(rename = "not_found")]
    NotFound,
    #[serde(rename = "access_denied")]
    AccessDenied,
    #[serde(rename = "too_large")]
    TooLarge,
    #[serde(rename = "invalid_calendar")]
    InvalidCalendar,
    #[serde(rename = "too_many_events")]
    TooManyEvents,
    #[serde(rename = "rate_limited")]
    RateLimited,
    #[serde(rename = "token_expired")]
    TokenExpired,
    #[serde(rename = "house_silent")]
    HouseSilent,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CalendarEvent {
    #[serde(rename = "allDay")]
    pub all_day: bool,
    pub calendar: CalendarRef,
    pub children: Vec<Uuid>,
    /// RFC3339, or the exclusive end date when allDay
    pub end: String,
    pub id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub location: Option<String>,
    #[serde(rename = "seriesId")]
    pub series_id: Uuid,
    /// RFC3339 in household time, or a date when allDay
    pub start: String,
    pub status: CalendarEventStatus,
    /// Up to 500 characters; missing means busy
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CalendarEventDetail {
    #[serde(rename = "allDay")]
    pub all_day: bool,
    pub calendar: CalendarRef,
    pub children: Vec<Uuid>,
    /// Up to 4000 characters; never sent to displays
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub description: Option<String>,
    pub end: String,
    pub id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub location: Option<String>,
    pub recurring: bool,
    #[serde(rename = "seriesId")]
    pub series_id: Uuid,
    pub start: String,
    pub status: CalendarEventDetailStatus,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CalendarEventDetailStatus {
    #[serde(rename = "confirmed")]
    Confirmed,
    #[serde(rename = "tentative")]
    Tentative,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CalendarEventStatus {
    #[serde(rename = "confirmed")]
    Confirmed,
    #[serde(rename = "tentative")]
    Tentative,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct CalendarList {
    pub calendars: Vec<CalendarSource>,
}

limited!(CalendarList);
impl Limits for CalendarList {
    fn check(&self) -> Result<(), Invalid> {
        count("calendars", &self.calendars, 0, 50)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CalendarRef {
    pub color: ProfileColor,
    pub id: Uuid,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct CalendarResponse {
    pub events: Vec<CalendarEvent>,
    /// Calendars whose events may be old, to say so beside them. No update for 3 hours.
    pub outdated: Vec<OutdatedCalendar>,
}

limited!(CalendarResponse);
impl Limits for CalendarResponse {
    fn check(&self) -> Result<(), Invalid> {
        count("outdated", &self.outdated, 0, 50)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct CalendarSource {
    pub color: ProfileColor,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub error: Option<CalendarErrorCode>,
    /// For a Google calendar, the account it is followed through
    #[serde(
        rename = "googleConnectionId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub google_connection_id: Option<Uuid>,
    /// For a calendar the house sends, the name it sends it under
    #[serde(
        rename = "houseKey",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub house_key: Option<String>,
    pub id: Uuid,
    #[serde(
        rename = "lastSyncAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_sync_at: Option<Timestamp>,
    /// Only for a link, the parent who added it
    #[serde(
        rename = "madeBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub made_by: Option<Maker>,
    pub name: String,
    /// `house`: sent by something in the house (replaceHouseEvents)
    pub provider: CalendarSourceProvider,
    #[serde(rename = "showOnDisplay")]
    pub show_on_display: bool,
    pub status: CalendarSourceStatus,
    pub version: i64,
}

limited!(CalendarSource);
impl Limits for CalendarSource {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.house_key {
            length("houseKey", one, 1, 64)?;
            pattern("houseKey", one, "^[a-z0-9][a-z0-9_.-]*$")?;
        }
        Ok(())
    }
}

/// `house`: sent by something in the house (replaceHouseEvents)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CalendarSourceProvider {
    #[serde(rename = "ics")]
    Ics,
    #[serde(rename = "google")]
    Google,
    #[serde(rename = "house")]
    House,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CalendarSourceStatus {
    #[serde(rename = "ok")]
    Ok,
    #[serde(rename = "error")]
    Error,
    #[serde(rename = "needs_reauth")]
    NeedsReauth,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct CancelRedemptionBody {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reason: Option<String>,
}

limited!(CancelRedemptionBody);
impl Limits for CancelRedemptionBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        if let Some(one) = &self.reason {
            length("reason", one, 0, 200)?;
        }
        Ok(())
    }
}

/// The cards the app itself knows; never a web address, HTML or code. A display needs the scope of the
/// same name (`tvs` needs `tv`, and `house` needs `home`). `home` is the home tiles that the house sends here.
/// `house` is a card whose content only the house has, such as a room: this server knows its opaque ID and
/// nothing else about it. `tasks`, `hours` and `training` belong to one parent, are only in a view that is `mine`, and
/// their content comes from the house too.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CardKind {
    #[serde(rename = "today")]
    Today,
    #[serde(rename = "tvs")]
    Tvs,
    #[serde(rename = "calendar")]
    Calendar,
    #[serde(rename = "meals")]
    Meals,
    #[serde(rename = "home")]
    Home,
    #[serde(rename = "house")]
    House,
    #[serde(rename = "tasks")]
    Tasks,
    #[serde(rename = "hours")]
    Hours,
    #[serde(rename = "training")]
    Training,
}

/// The whole width or half of it. Two halves in a row sit side by side. `today` for all children is always shown full.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CardSize {
    #[serde(rename = "full")]
    Full,
    #[serde(rename = "half")]
    Half,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CheckRoutineStepBody {
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    /// The household's date it was done on. Optional for now; today when left out.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub day: Option<Date>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Child {
    pub archived: bool,
    pub color: ProfileColor,
    pub id: Uuid,
    pub name: String,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChildTv {
    /// TV time with some left, oldest first (watched in this order)
    pub credits: Vec<TvCredit>,
    #[serde(deserialize_with = "or_null")]
    pub hours: Option<WindowStatus>,
    #[serde(rename = "secondsRemaining")]
    pub seconds_remaining: i64,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    /// TVs asking "Who's watching?" now with nobody on them, oldest first
    pub waiting: Vec<WaitingTv>,
    #[serde(deserialize_with = "or_null")]
    pub watching: Option<Watching>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Chore {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date: Option<Date>,
    /// There when it has a date
    #[serde(
        rename = "dateState",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date_state: Option<DateState>,
    /// Empty when it has a date; every day is all seven
    pub days: Vec<i64>,
    pub id: Uuid,
    pub points: i64,
    pub title: String,
    pub version: i64,
}

limited!(Chore);
impl Limits for Chore {
    fn check(&self) -> Result<(), Invalid> {
        count("days", &self.days, 0, 7)?;
        unique("days", &self.days)?;
        for one in &self.days {
            whole("days", one, 0, 6)?;
        }
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ChoreEdit {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date: Option<Date>,
    pub days: Vec<i64>,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub points: i64,
    pub title: String,
}

limited!(ChoreEdit);
impl Limits for ChoreEdit {
    fn check(&self) -> Result<(), Invalid> {
        count("days", &self.days, 0, 7)?;
        unique("days", &self.days)?;
        for one in &self.days {
            whole("days", one, 0, 6)?;
        }
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        whole("points", &self.points, 0, 1000)?;
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

/// Every TV (all) or the ones listed, not both
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ChosenTvs {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub all: Option<bool>,
    #[serde(
        rename = "tvIds",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub tv_ids: Option<Vec<Uuid>>,
}

limited!(ChosenTvs);
impl Limits for ChosenTvs {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.tv_ids {
            count("tvIds", one, 1, 50)?;
            unique("tvIds", one)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Claude {
    pub available: bool,
    #[serde(
        rename = "lastAsked",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_asked: Option<ClaudeLastAsked>,
    /// Every parent said yes to these terms, and it is available
    pub on: bool,
    /// When the last yes came that turned it on. Missing while it is off.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub since: Option<Timestamp>,
    /// Which words on the page count now
    pub terms: i64,
    /// The names of the parents whose yes is missing
    #[serde(rename = "waitsFor")]
    pub waits_for: Vec<String>,
    /// The caller's own answer. `old` is a yes to other terms, which doesn't count. Missing when they never answered.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub yours: Option<ClaudeYours>,
}

limited!(Claude);
impl Limits for Claude {
    fn check(&self) -> Result<(), Invalid> {
        count("waitsFor", &self.waits_for, 0, 20)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ClaudeAnswer {
    pub terms: i64,
    pub yes: bool,
}

limited!(ClaudeAnswer);
impl Limits for ClaudeAnswer {
    fn check(&self) -> Result<(), Invalid> {
        whole("terms", &self.terms, 1, 1000)?;
        Ok(())
    }
}

/// One thing to add with one tap. It has the fields of HelpSuggestion, so both are drawn the same way: `meal` has a
/// `date` and a `slot`; `chore` has a `childId`, `points`, and either `days` or a `date`. This server checked them.
///
/// `title` is the only text in here that Claude wrote, and what it wrote can come from an invitation or a page that
/// it read. Show it as plain text, in quotes, as Claude's words. Never in a heading, in a button or in a sentence of the
/// app's own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ClaudeEntry {
    pub added: bool,
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date: Option<Date>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub days: Option<Vec<i64>>,
    pub id: Uuid,
    pub kind: ClaudeEntryKind,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub points: Option<i64>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub problem: Option<ClaudeEntryProblem>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub slot: Option<MealSlot>,
    /// Claude's words, not the app's
    pub title: String,
}

limited!(ClaudeEntry);
impl Limits for ClaudeEntry {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.days {
            count("days", one, 0, 7)?;
            unique("days", one)?;
            for one in one {
                whole("days", one, 0, 6)?;
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClaudeEntryKind {
    #[serde(rename = "meal")]
    Meal,
    #[serde(rename = "chore")]
    Chore,
}

/// Why it can't be added as things are now. Missing when it can. `slot_taken`: that day has a meal there by now.
/// `already_there`: this child has a chore with that title on that day, or on one of those weekdays.
/// `child_gone`: the child was archived or deleted. `day_over`: its day is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClaudeEntryProblem {
    #[serde(rename = "slot_taken")]
    SlotTaken,
    #[serde(rename = "already_there")]
    AlreadyThere,
    #[serde(rename = "child_gone")]
    ChildGone,
    #[serde(rename = "day_over")]
    DayOver,
}

/// When a parent's Claude last used one of its tools here. Missing when none did in the last 30 days.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClaudeLastAsked {
    pub at: Timestamp,
    /// The parent whose Claude it was
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ClaudeProposal {
    pub at: Timestamp,
    pub entries: Vec<ClaudeEntry>,
    pub id: Uuid,
    /// The parent whose Claude proposed it
    pub name: String,
    /// When it goes away by itself
    pub until: Timestamp,
}

limited!(ClaudeProposal);
impl Limits for ClaudeProposal {
    fn check(&self) -> Result<(), Invalid> {
        count("entries", &self.entries, 0, 21)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ClaudeProposalList {
    pub proposals: Vec<ClaudeProposal>,
}

limited!(ClaudeProposalList);
impl Limits for ClaudeProposalList {
    fn check(&self) -> Result<(), Invalid> {
        count("proposals", &self.proposals, 0, 5)?;
        Ok(())
    }
}

/// The caller's own answer. `old` is a yes to other terms, which doesn't count. Missing when they never answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ClaudeYours {
    #[serde(rename = "yes")]
    Yes,
    #[serde(rename = "no")]
    No,
    #[serde(rename = "old")]
    Old,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ClearMealQuery {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
}

limited!(ClearMealQuery);
impl Limits for ClearMealQuery {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CompleteChoreBody {
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    /// The household's date it was done on. Optional for now; today when left out.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub day: Option<Date>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConfirmScreenTimeLockedBody {
    pub window: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct CorrectPointsBody {
    /// What to add; negative takes points away
    pub points: i64,
    pub reason: String,
}

limited!(CorrectPointsBody);
impl Limits for CorrectPointsBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("points", &self.points, -10000, 10000)?;
        length("reason", &self.reason, 1, 200)?;
        pattern("reason", &self.reason, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct CreateChildBody {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub color: Option<ProfileColor>,
    pub name: String,
}

limited!(CreateChildBody);
impl Limits for CreateChildBody {
    fn check(&self) -> Result<(), Invalid> {
        length("name", &self.name, 1, 40)?;
        pattern("name", &self.name, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CreateCredentialAnswer {
    pub credential: Credential,
    /// Shown once
    pub secret: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct CreateCredentialBody {
    #[serde(rename = "allChildren", default)]
    pub all_children: bool,
    /// For learning:award, the rules it may award with (at least one); otherwise none
    #[serde(
        rename = "awardRuleIds",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub award_rule_ids: Option<Vec<Uuid>>,
    #[serde(
        rename = "childIds",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_ids: Option<Vec<Uuid>>,
    pub kind: CreateCredentialBodyKind,
    pub name: String,
    /// One for a service, any number for an assistant
    pub scopes: Vec<String>,
}

limited!(CreateCredentialBody);
impl Limits for CreateCredentialBody {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.award_rule_ids {
            count("awardRuleIds", one, 0, 100)?;
            unique("awardRuleIds", one)?;
        }
        if let Some(one) = &self.child_ids {
            count("childIds", one, 0, 50)?;
            unique("childIds", one)?;
        }
        length("name", &self.name, 1, 80)?;
        pattern("name", &self.name, "\\S")?;
        count("scopes", &self.scopes, 1, 32)?;
        unique("scopes", &self.scopes)?;
        for one in &self.scopes {
            length("scopes", one, 0, 64)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CreateCredentialBodyKind {
    #[serde(rename = "service")]
    Service,
    #[serde(rename = "assistant")]
    Assistant,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateDevicePairingBody {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateDeviceWebSessionAnswer {
    #[serde(rename = "expiresAt")]
    pub expires_at: Timestamp,
    /// Same origin, /device/session?token=…
    pub url: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Credential {
    #[serde(rename = "allChildren")]
    pub all_children: bool,
    #[serde(rename = "awardRuleIds")]
    pub award_rule_ids: Vec<Uuid>,
    #[serde(rename = "childIds")]
    pub child_ids: Vec<Uuid>,
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    #[serde(
        rename = "expiresAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub expires_at: Option<Timestamp>,
    pub id: Uuid,
    pub kind: CredentialKind,
    #[serde(
        rename = "madeBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub made_by: Option<Maker>,
    pub name: String,
    pub scopes: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CredentialKind {
    #[serde(rename = "service")]
    Service,
    #[serde(rename = "assistant")]
    Assistant,
}

/// Banked time with some left
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Credit {
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    /// The parent who gave it, by name
    #[serde(
        rename = "grantedBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub granted_by: Option<String>,
    pub id: Uuid,
    pub minutes: i64,
    #[serde(
        rename = "redemptionId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub redemption_id: Option<Uuid>,
    #[serde(
        rename = "rewardTitle",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reward_title: Option<String>,
    /// What it holds
    pub seconds: i64,
    /// A reward bought with points, a parent's grant, or a yes to "Ask for more time"
    pub source: CreditSource,
    #[serde(rename = "usedSeconds")]
    pub used_seconds: i64,
}

/// A reward bought with points, a parent's grant, or a yes to "Ask for more time"
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CreditSource {
    #[serde(rename = "redemption")]
    Redemption,
    #[serde(rename = "grant")]
    Grant,
    #[serde(rename = "time_request")]
    TimeRequest,
}

/// How a chore with a date is going. `missed` is an open one after its date. It stays on the list and can
/// still be done (completeChore).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DateState {
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "pending")]
    Pending,
    #[serde(rename = "complete")]
    Complete,
    #[serde(rename = "missed")]
    Missed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    pub id: Uuid,
    pub state: DecisionState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DecisionState {
    #[serde(rename = "approved")]
    Approved,
    #[serde(rename = "rejected")]
    Rejected,
}

/// `child` is null when the device's child was archived. Such a device can't act (its signed requests get 401) until an adult gives it to another child.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct Device {
    /// When the app on it stops opening, if that is less than 30 days away or over
    #[serde(
        rename = "appEndsAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub app_ends_at: Option<Timestamp>,
    #[serde(deserialize_with = "or_null")]
    pub child: Option<DeviceChild>,
    pub id: Uuid,
    #[serde(
        rename = "lastSeenAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_seen_at: Option<Timestamp>,
    /// Only in the list, and only once the device has said it
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub lock: Option<DeviceLock>,
    #[serde(
        rename = "madeBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub made_by: Option<Maker>,
    pub name: String,
    #[serde(rename = "pairedAt")]
    pub paired_at: Timestamp,
    pub platform: Platform,
}

limited!(Device);
impl Limits for Device {
    fn check(&self) -> Result<(), Invalid> {
        length("name", &self.name, 1, 80)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeviceChild {
    pub color: ProfileColor,
    pub id: Uuid,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct DeviceHousehold {
    pub id: Uuid,
    /// The message to show; the default when the household has none
    #[serde(rename = "lockMessage")]
    pub lock_message: String,
    pub name: String,
    /// IANA zone name; the household day follows it
    #[serde(rename = "timeZone")]
    pub time_zone: String,
}

limited!(DeviceHousehold);
impl Limits for DeviceHousehold {
    fn check(&self) -> Result<(), Invalid> {
        length("lockMessage", &self.lock_message, 1, 200)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeviceLock {
    /// In the last seven days its time was over, and the apps locked only later
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub late: Option<DeviceLockLate>,
    pub since: Timestamp,
    /// What the device last said, seen from here. `open`: the child has time. `open_by_parent`: a parent opened it on the device, behind the PIN. `open_without_time`: it is open for longer than the child has time. `unheard`: its time is over, when it locks by itself, but it hasn't said so. `no_permission` and `needs_apps`: nothing is locked, until a parent gives the Screen Time permission on it, or chooses the apps to lock
    pub state: DeviceLockState,
    /// When it locks by itself, or should have
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub until: Option<Timestamp>,
}

/// In the last seven days its time was over, and the apps locked only later
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeviceLockLate {
    #[serde(rename = "lockedAt")]
    pub locked_at: Timestamp,
    #[serde(rename = "overAt")]
    pub over_at: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct DeviceLockReport {
    /// It is open that long because a parent opened it on the device, behind the PIN
    #[serde(
        rename = "byParent",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub by_parent: Option<bool>,
    /// The time was over, and the apps locked only later
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub late: Option<DeviceLockReportLate>,
    #[serde(
        rename = "openSeconds",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub open_seconds: Option<i64>,
    /// `no_permission`: it may not lock anything, because the Screen Time permission is missing. `needs_apps`: it doesn't know which apps to lock, and a parent has to choose them on it
    pub state: DeviceLockReportState,
}

limited!(DeviceLockReport);
impl Limits for DeviceLockReport {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.open_seconds {
            whole("openSeconds", one, 1, 2592000)?;
        }
        Ok(())
    }
}

/// The time was over, and the apps locked only later
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct DeviceLockReportLate {
    #[serde(rename = "lockedSecondsAgo")]
    pub locked_seconds_ago: i64,
    #[serde(rename = "overSecondsAgo")]
    pub over_seconds_ago: i64,
}

limited!(DeviceLockReportLate);
impl Limits for DeviceLockReportLate {
    fn check(&self) -> Result<(), Invalid> {
        whole("lockedSecondsAgo", &self.locked_seconds_ago, 0, 2592000)?;
        whole("overSecondsAgo", &self.over_seconds_ago, 0, 2592000)?;
        Ok(())
    }
}

/// `no_permission`: it may not lock anything, because the Screen Time permission is missing. `needs_apps`: it doesn't know which apps to lock, and a parent has to choose them on it
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DeviceLockReportState {
    #[serde(rename = "locked")]
    Locked,
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "no_permission")]
    NoPermission,
    #[serde(rename = "needs_apps")]
    NeedsApps,
}

/// What the device last said, seen from here. `open`: the child has time. `open_by_parent`: a parent opened it on the device, behind the PIN. `open_without_time`: it is open for longer than the child has time. `unheard`: its time is over, when it locks by itself, but it hasn't said so. `no_permission` and `needs_apps`: nothing is locked, until a parent gives the Screen Time permission on it, or chooses the apps to lock
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DeviceLockState {
    #[serde(rename = "locked")]
    Locked,
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "open_by_parent")]
    OpenByParent,
    #[serde(rename = "open_without_time")]
    OpenWithoutTime,
    #[serde(rename = "unheard")]
    Unheard,
    #[serde(rename = "no_permission")]
    NoPermission,
    #[serde(rename = "needs_apps")]
    NeedsApps,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct DevicePairRequest {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub code: Option<String>,
    pub name: String,
    pub platform: Platform,
    pub proof: String,
    /// The 65-byte uncompressed P-256 point (X9.63), standard base64
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub token: Option<String>,
}

limited!(DevicePairRequest);
impl Limits for DevicePairRequest {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.code {
            length("code", one, 0, 16)?;
        }
        length("name", &self.name, 1, 80)?;
        pattern("proof", &self.proof, "^[A-Za-z0-9_-]{86}$")?;
        length("publicKey", &self.public_key, 0, 100)?;
        if let Some(one) = &self.token {
            length("token", one, 0, 64)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct DevicePairingOffer {
    /// Eight characters as XXXX-XXXX, from an alphabet without look-alikes
    pub code: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: Timestamp,
    pub id: Uuid,
    /// The QR code of qrPayload (error correction M), row by row; "1" is a dark module
    #[serde(rename = "qrModules")]
    pub qr_modules: Vec<String>,
    /// opencozy-pair:v1?origin=<url-encoded origin>&token=<token>
    #[serde(rename = "qrPayload")]
    pub qr_payload: String,
    /// 43 characters, base64url
    pub token: String,
}

limited!(DevicePairingOffer);
impl Limits for DevicePairingOffer {
    fn check(&self) -> Result<(), Invalid> {
        count("qrModules", &self.qr_modules, 0, 177)?;
        for one in &self.qr_modules {
            length("qrModules", one, 0, 177)?;
            pattern("qrModules", one, "^[01]+$")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeviceSelf {
    pub device: Device,
    pub household: DeviceHousehold,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct Devices {
    #[serde(rename = "defaultLockMessage")]
    pub default_lock_message: String,
    pub devices: Vec<Device>,
    /// The household's own message; null means the default
    #[serde(rename = "lockMessage", deserialize_with = "or_null")]
    pub lock_message: Option<String>,
}

limited!(Devices);
impl Limits for Devices {
    fn check(&self) -> Result<(), Invalid> {
        length("defaultLockMessage", &self.default_lock_message, 1, 200)?;
        count("devices", &self.devices, 0, 200)?;
        if let Some(one) = &self.lock_message {
            length("lockMessage", one, 1, 200)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct DisconnectGoogleQuery {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
}

limited!(DisconnectGoogleQuery);
impl Limits for DisconnectGoogleQuery {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Display {
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    #[serde(rename = "expiresAt")]
    pub expires_at: Timestamp,
    pub id: Uuid,
    #[serde(
        rename = "madeBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub made_by: Option<Maker>,
    pub name: String,
    /// The parent whose own display this is. Missing for one of the whole family.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub owner: Option<Maker>,
    pub scopes: Vec<DisplayScope>,
    /// The views it shows, in the order of its tabs; empty for the standard wall. Another parent's own ones are left out.
    #[serde(rename = "viewIds")]
    pub view_ids: Vec<Uuid>,
}

limited!(Display);
impl Limits for Display {
    fn check(&self) -> Result<(), Invalid> {
        count("viewIds", &self.view_ids, 0, 8)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisplayScope {
    #[serde(rename = "today")]
    Today,
    #[serde(rename = "tv")]
    Tv,
    #[serde(rename = "calendar")]
    Calendar,
    #[serde(rename = "meals")]
    Meals,
    #[serde(rename = "home")]
    Home,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct DisplaySession {
    pub household: Household,
    /// Only for a personal display. Identifies its parent without giving the display any adult rights.
    #[serde(
        rename = "ownerId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub owner_id: Option<Uuid>,
    /// Its views, in the order of its tabs. Missing for the standard wall.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub pages: Option<Vec<WallPage>>,
    pub scopes: Vec<DisplayScope>,
}

limited!(DisplaySession);
impl Limits for DisplaySession {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.pages {
            count("pages", one, 0, 8)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DisplayTv {
    pub asking: bool,
    pub id: Uuid,
    pub name: String,
    #[serde(rename = "openClosesAt", deserialize_with = "or_null")]
    pub open_closes_at: Option<Timestamp>,
    #[serde(rename = "openUntil", deserialize_with = "or_null")]
    pub open_until: Option<Timestamp>,
    pub power: TvPower,
    #[serde(deserialize_with = "or_null")]
    pub room: Option<String>,
    #[serde(deserialize_with = "or_null")]
    pub session: Option<DisplayTvSession>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DisplayTvList {
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    pub tvs: Vec<DisplayTv>,
}

/// Who is watching; a parents session has no countdown
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DisplayTvSession {
    #[serde(rename = "childId", deserialize_with = "or_null")]
    pub child_id: Option<Uuid>,
    #[serde(rename = "childName", deserialize_with = "or_null")]
    pub child_name: Option<String>,
    #[serde(rename = "endsAt", deserialize_with = "or_null")]
    pub ends_at: Option<Timestamp>,
    #[serde(rename = "secondsRemaining", deserialize_with = "or_null")]
    pub seconds_remaining: Option<i64>,
    pub watcher: DisplayTvSessionWatcher,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DisplayTvSessionWatcher {
    #[serde(rename = "parents")]
    Parents,
    #[serde(rename = "child")]
    Child,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DoneHere {
    pub day: Date,
    pub kind: DoneHereKind,
    /// False while it waits for a parent. Its points aren't in `points` then
    pub paid: bool,
    pub points: i64,
    pub title: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum DoneHereKind {
    #[serde(rename = "chore")]
    Chore,
    #[serde(rename = "routine")]
    Routine,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EndResult {
    #[serde(rename = "cutSeconds")]
    pub cut_seconds: i64,
    #[serde(
        rename = "endedAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub ended_at: Option<Timestamp>,
    #[serde(rename = "forfeitedSeconds")]
    pub forfeited_seconds: i64,
    /// With `queued`, when the running window still ends
    #[serde(
        rename = "keptUntil",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub kept_until: Option<Timestamp>,
    /// As if the iPad confirmed now; banked once it does, less what runs until then
    #[serde(rename = "refundedSeconds")]
    pub refunded_seconds: i64,
    pub scope: EndResultScope,
    #[serde(rename = "screenTime")]
    pub screen_time: ScreenTime,
    /// Windows ended or cancelled
    pub windows: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum EndResultScope {
    #[serde(rename = "now")]
    Now,
    #[serde(rename = "queued")]
    Queued,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EndScreenTimeBody {
    #[serde(default)]
    pub refund: bool,
    #[serde(default)]
    pub scope: EndScreenTimeBodyScope,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
pub enum EndScreenTimeBodyScope {
    #[default]
    #[serde(rename = "now")]
    Now,
    #[serde(rename = "queued")]
    Queued,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EndedTvSession {
    #[serde(deserialize_with = "or_null")]
    pub session: Option<TvSession>,
}

/// Time a parent ended early, until the child's device says that it is no longer open for it
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Ending {
    /// What would go back to the bank if the device confirmed now
    #[serde(rename = "refundSeconds")]
    pub refund_seconds: i64,
    /// When it all runs out by itself, with nothing put back
    pub until: Timestamp,
    /// The first window that is ending; every window behind it is too
    pub window: Uuid,
}

limited!(Ending);
impl Limits for Ending {
    fn check(&self) -> Result<(), Invalid> {
        whole("refundSeconds", &self.refund_seconds, 0, i64::MAX)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Error {
    pub error: ErrorDetail,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ErrorDetail {
    /// Stable, machine-readable, snake_case
    pub code: String,
    /// Safe to show to the user; never contains internals
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ForfeitScreenTimeCreditAnswer {
    #[serde(rename = "forfeitedSeconds")]
    pub forfeited_seconds: i64,
    #[serde(rename = "screenTime")]
    pub screen_time: ScreenTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ForfeitScreenTimeCreditBody {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ForfeitTvCreditAnswer {
    #[serde(rename = "forfeitedSeconds")]
    pub forfeited_seconds: i64,
    pub tv: ChildTv,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ForfeitTvCreditBody {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct FulfilRedemptionBody {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
}

limited!(FulfilRedemptionBody);
impl Limits for FulfilRedemptionBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GetCalendarQuery {
    pub from: Date,
    /// Exclusive
    pub to: Date,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GetDeviceWebSessionAnswer {
    pub child: Child,
    #[serde(rename = "expiresAt")]
    pub expires_at: Timestamp,
    pub household: DeviceHousehold,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GetGamesAllowancesAnswer {
    pub allowances: Vec<GetGamesAllowancesAnswerAllowancesItem>,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct GetGamesAllowancesAnswerAllowancesItem {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(rename = "secondsRemaining")]
    pub seconds_remaining: i64,
}

limited!(GetGamesAllowancesAnswerAllowancesItem);
impl Limits for GetGamesAllowancesAnswerAllowancesItem {
    fn check(&self) -> Result<(), Invalid> {
        whole("secondsRemaining", &self.seconds_remaining, 1, 300)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GetMealWeekQuery {
    /// Any date in the week
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub week: Option<Date>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GetStartedAnswer {
    pub started: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GoogleCalendar {
    /// Set when the household follows it
    #[serde(
        rename = "calendarId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub calendar_id: Option<Uuid>,
    #[serde(rename = "googleId")]
    pub google_id: String,
    pub name: String,
    pub primary: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct GoogleCalendarList {
    pub calendars: Vec<GoogleCalendar>,
}

limited!(GoogleCalendarList);
impl Limits for GoogleCalendarList {
    fn check(&self) -> Result<(), Invalid> {
        count("calendars", &self.calendars, 0, 500)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct GoogleCallbackQuery {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub code: Option<String>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub error: Option<String>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub state: Option<String>,
}

limited!(GoogleCallbackQuery);
impl Limits for GoogleCallbackQuery {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.code {
            length("code", one, 0, 2048)?;
        }
        if let Some(one) = &self.error {
            length("error", one, 0, 200)?;
        }
        if let Some(one) = &self.state {
            length("state", one, 0, 128)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GoogleConnectStart {
    /// Google's consent page; open it in this browser tab.
    #[serde(rename = "authorizeUrl")]
    pub authorize_url: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GoogleConnection {
    /// How many of its calendars the household follows
    pub calendars: i64,
    pub email: String,
    pub id: Uuid,
    /// Who connected it last. Only they see the list of its calendars.
    #[serde(rename = "madeBy")]
    pub made_by: Maker,
    /// Google no longer accepts the token; connect the account again.
    #[serde(rename = "needsReconnect")]
    pub needs_reconnect: bool,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct GoogleConnectionList {
    pub connections: Vec<GoogleConnection>,
    pub enabled: bool,
}

limited!(GoogleConnectionList);
impl Limits for GoogleConnectionList {
    fn check(&self) -> Result<(), Invalid> {
        count("connections", &self.connections, 0, 10)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct GrantScreenTimeBody {
    pub minutes: i64,
    #[serde(rename = "startNow", default)]
    pub start_now: bool,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub target: Option<Target>,
}

limited!(GrantScreenTimeBody);
impl Limits for GrantScreenTimeBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("minutes", &self.minutes, 1, 240)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Help {
    pub available: bool,
    /// About how many US cents that came to at the service's list price, rounded up. Missing for a model whose price
    /// this server doesn't know.
    #[serde(
        rename = "centsThisMonth",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub cents_this_month: Option<i64>,
    /// Whether this server can pay (`pays` included)
    pub included: bool,
    /// It is set up and every parent said yes
    pub on: bool,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub setup: Option<HelpSetupShown>,
    /// Which words on the page count now
    pub terms: i64,
    /// Questions sent this month, by the whole family
    #[serde(rename = "usedThisMonth")]
    pub used_this_month: i64,
    /// The names of the parents whose yes is missing
    #[serde(rename = "waitsFor")]
    pub waits_for: Vec<String>,
    /// The caller's own answer. `old` is a yes to other terms or another service, which doesn't count. Missing
    /// when they never answered.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub yours: Option<HelpYours>,
}

limited!(Help);
impl Limits for Help {
    fn check(&self) -> Result<(), Invalid> {
        count("waitsFor", &self.waits_for, 0, 20)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HelpAnswer {
    pub service: HelpService,
    pub terms: i64,
    /// The setup's version that the page showed. After any change since then, 409 `other_terms`.
    pub version: i64,
    pub yes: bool,
}

limited!(HelpAnswer);
impl Limits for HelpAnswer {
    fn check(&self) -> Result<(), Invalid> {
        whole("terms", &self.terms, 1, 1000)?;
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

/// A part of the family's data that a question may need. `day`: the children's first names, their chores and
/// routines, and what is done. `calendar`: titles, times and who it is for, only of calendars that show on the wall
/// (`showOnDisplay`). `meals`: what is planned. `points`: each child's points, and the rewards.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpPart {
    #[serde(rename = "day")]
    Day,
    #[serde(rename = "calendar")]
    Calendar,
    #[serde(rename = "meals")]
    Meals,
    #[serde(rename = "points")]
    Points,
}

/// The family with a key of its own, or whoever runs this server. Nothing changes from one to the other by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpPays {
    #[serde(rename = "own")]
    Own,
    #[serde(rename = "included")]
    Included,
}

/// `bad_key`: the service doesn't take the key any more. `no_credit`: its account is empty or at its own limit.
/// `busy`: too many questions at the service, or it is down. `wont_answer`: it declined. `our_mistake`: it didn't take
/// what was sent, or no longer has the model. `unfinished`: no answer that could be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpProblem {
    #[serde(rename = "bad_key")]
    BadKey,
    #[serde(rename = "no_credit")]
    NoCredit,
    #[serde(rename = "busy")]
    Busy,
    #[serde(rename = "wont_answer")]
    WontAnswer,
    #[serde(rename = "our_mistake")]
    OurMistake,
    #[serde(rename = "unfinished")]
    Unfinished,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HelpQuestion {
    /// The service's own words. Show them as plain text, never as links, pictures or HTML.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub answer: Option<String>,
    pub at: Timestamp,
    pub id: Uuid,
    /// Which parts were sent with this question
    #[serde(rename = "lookedAt")]
    pub looked_at: Vec<HelpPart>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub problem: Option<HelpProblem>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub service: Option<HelpService>,
    pub state: HelpQuestionState,
    pub suggestions: Vec<HelpSuggestion>,
    pub text: String,
}

limited!(HelpQuestion);
impl Limits for HelpQuestion {
    fn check(&self) -> Result<(), Invalid> {
        count("lookedAt", &self.looked_at, 0, 4)?;
        count("suggestions", &self.suggestions, 0, 21)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HelpQuestionList {
    pub questions: Vec<HelpQuestion>,
}

limited!(HelpQuestionList);
impl Limits for HelpQuestionList {
    fn check(&self) -> Result<(), Invalid> {
        count("questions", &self.questions, 0, 100)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpQuestionState {
    #[serde(rename = "asked")]
    Asked,
    #[serde(rename = "answered")]
    Answered,
    #[serde(rename = "failed")]
    Failed,
}

/// Who answers. `compatible` is any service on the internet that speaks like OpenAI's, at an address that a
/// parent types.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpService {
    #[serde(rename = "anthropic")]
    Anthropic,
    #[serde(rename = "openai")]
    Openai,
    #[serde(rename = "compatible")]
    Compatible,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HelpSetup {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub address: Option<String>,
    /// 0 the first time
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    /// From the service's own page for keys. Only with `pays` own.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub key: Option<String>,
    pub model: String,
    pub pays: HelpPays,
    #[serde(rename = "questionsAMonth")]
    pub questions_a_month: i64,
    pub service: HelpService,
    /// Only for `openai`, and there it has to be true: a parent says that OpenAI approved zero data retention for
    /// this account. OpenAI asks for that before it gets data about children under 13.
    #[serde(
        rename = "zeroRetention",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub zero_retention: Option<bool>,
}

limited!(HelpSetup);
impl Limits for HelpSetup {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.address {
            length("address", one, 9, 300)?;
            pattern("address", one, "^https://")?;
        }
        whole("expectedVersion", &self.expected_version, 0, 2147483647)?;
        if let Some(one) = &self.key {
            length("key", one, 8, 400)?;
            pattern("key", one, "^[!-~]+$")?;
        }
        length("model", &self.model, 1, 100)?;
        pattern("model", &self.model, "^[A-Za-z0-9][A-Za-z0-9._:/@-]*$")?;
        whole("questionsAMonth", &self.questions_a_month, 1, 2000)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HelpSetupShown {
    /// For `compatible`, where the questions go
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub host: Option<String>,
    /// The key's last four characters
    #[serde(
        rename = "keyEnding",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub key_ending: Option<String>,
    pub model: String,
    pub pays: HelpPays,
    #[serde(rename = "questionsAMonth")]
    pub questions_a_month: i64,
    pub service: HelpService,
    pub version: i64,
}

limited!(HelpSetupShown);
impl Limits for HelpSetupShown {
    fn check(&self) -> Result<(), Invalid> {
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

/// Something to add with one tap. This server checked it, and the page words it from these fields. `meal` has a
/// `date` and a `slot`; `chore` has a `childId`, `points`, and either `days` or a `date`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HelpSuggestion {
    pub added: bool,
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date: Option<Date>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub days: Option<Vec<i64>>,
    pub id: Uuid,
    pub kind: HelpSuggestionKind,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub points: Option<i64>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub slot: Option<MealSlot>,
    pub title: String,
}

limited!(HelpSuggestion);
impl Limits for HelpSuggestion {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.days {
            count("days", one, 0, 7)?;
            unique("days", one)?;
            for one in one {
                whole("days", one, 0, 6)?;
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpSuggestionKind {
    #[serde(rename = "meal")]
    Meal,
    #[serde(rename = "chore")]
    Chore,
}

/// The caller's own answer. `old` is a yes to other terms or another service, which doesn't count. Missing
/// when they never answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HelpYours {
    #[serde(rename = "yes")]
    Yes,
    #[serde(rename = "no")]
    No,
    #[serde(rename = "old")]
    Old,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct History {
    pub balance: i64,
    /// The newest 200
    pub entries: Vec<HistoryEntry>,
}

/// Until it is 30 days old it has `at`, and from then on only the `day`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HistoryEntry {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub at: Option<Timestamp>,
    /// The adult who decided it, by name
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub by: Option<String>,
    /// The household's day it was on
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub day: Option<Date>,
    /// The device it happened on, by name
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub device: Option<String>,
    pub id: Uuid,
    /// corrected is a parent putting the points right; one_more_minute is the child asking for one more minute on the locked iPad (no points)
    pub kind: HistoryEntryKind,
    /// Signed; negative takes points away
    pub points: i64,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reason: Option<String>,
    #[serde(
        rename = "reversedBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reversed_by: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reverses: Option<Uuid>,
    /// After a year only general words, and no reason
    pub title: String,
}

/// corrected is a parent putting the points right; one_more_minute is the child asking for one more minute on the locked iPad (no points)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HistoryEntryKind {
    #[serde(rename = "earned")]
    Earned,
    #[serde(rename = "reversed")]
    Reversed,
    #[serde(rename = "redeemed")]
    Redeemed,
    #[serde(rename = "refunded")]
    Refunded,
    #[serde(rename = "corrected")]
    Corrected,
    #[serde(rename = "one_more_minute")]
    OneMoreMinute,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HomeTile {
    /// When it came
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub at: Option<Timestamp>,
    pub id: Uuid,
    pub key: String,
    pub kind: HomeTileKind,
    pub label: String,
    /// From then on, show it as old, with the time it came
    #[serde(
        rename = "oldAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub old_at: Option<Timestamp>,
    /// The last one the house sent; missing until it has, together with `at` and `oldAt`
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub value: Option<String>,
    pub version: i64,
}

limited!(HomeTile);
impl Limits for HomeTile {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        if let Some(one) = &self.value {
            length("value", one, 0, 6)?;
            pattern(
                "value",
                one,
                "^(-?[0-9]{1,3}([.][0-9])?|open|closed|on|off)$",
            )?;
        }
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HomeTileEdit {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub key: String,
    pub kind: HomeTileKind,
    pub label: String,
}

limited!(HomeTileEdit);
impl Limits for HomeTileEdit {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        length("label", &self.label, 1, 40)?;
        pattern("label", &self.label, "\\S")?;
        Ok(())
    }
}

/// What a tile shows, and the only values it takes: `celsius` and `fahrenheit` a number with at most
/// one decimal, `humidity` 0 to 100 (percent), `door` (or a window) `open` or `closed`, `appliance`
/// `on` or `off`. There is no kind for a camera, a lock or who is home, on purpose.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HomeTileKind {
    #[serde(rename = "celsius")]
    Celsius,
    #[serde(rename = "fahrenheit")]
    Fahrenheit,
    #[serde(rename = "humidity")]
    Humidity,
    #[serde(rename = "door")]
    Door,
    #[serde(rename = "appliance")]
    Appliance,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HomeTileReport {
    pub values: Vec<HomeTileReportValuesItem>,
}

limited!(HomeTileReport);
impl Limits for HomeTileReport {
    fn check(&self) -> Result<(), Invalid> {
        count("values", &self.values, 1, 24)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HomeTileReportResult {
    pub ignored: Vec<String>,
}

limited!(HomeTileReportResult);
impl Limits for HomeTileReportResult {
    fn check(&self) -> Result<(), Invalid> {
        count("ignored", &self.ignored, 0, 24)?;
        for one in &self.ignored {
            length("ignored", one, 1, 64)?;
            pattern("ignored", one, "^[a-z0-9][a-z0-9_.-]*$")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HomeTileReportValuesItem {
    pub key: String,
    pub value: String,
}

limited!(HomeTileReportValuesItem);
impl Limits for HomeTileReportValuesItem {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        length("value", &self.value, 0, 6)?;
        pattern(
            "value",
            &self.value,
            "^(-?[0-9]{1,3}([.][0-9])?|open|closed|on|off)$",
        )?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct HomeTiles {
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    pub tiles: Vec<HomeTile>,
}

limited!(HomeTiles);
impl Limits for HomeTiles {
    fn check(&self) -> Result<(), Invalid> {
        count("tiles", &self.tiles, 0, 24)?;
        Ok(())
    }
}

/// Open now until `closesAt`, or closed until `opensAt`
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HoursNow {
    #[serde(
        rename = "closesAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub closes_at: Option<Timestamp>,
    pub open: bool,
    #[serde(
        rename = "opensAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub opens_at: Option<Timestamp>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HoursWindow {
    pub end: String,
    pub start: String,
}

limited!(HoursWindow);
impl Limits for HoursWindow {
    fn check(&self) -> Result<(), Invalid> {
        pattern("end", &self.end, "^([01][0-9]|2[0-3]):[0-5][0-9]$")?;
        pattern("start", &self.start, "^([01][0-9]|2[0-3]):[0-5][0-9]$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HouseEvents {
    #[serde(rename = "allDay")]
    pub all_day: Vec<HouseEventsAllDayItem>,
    pub calendar: String,
    pub from: Date,
    pub timed: Vec<HouseEventsTimedItem>,
    /// Exclusive
    pub to: Date,
}

limited!(HouseEvents);
impl Limits for HouseEvents {
    fn check(&self) -> Result<(), Invalid> {
        count("allDay", &self.all_day, 0, 100)?;
        length("calendar", &self.calendar, 1, 64)?;
        pattern("calendar", &self.calendar, "^[a-z0-9][a-z0-9_.-]*$")?;
        count("timed", &self.timed, 0, 300)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HouseEventsAllDayItem {
    /// Exclusive
    pub end: Date,
    pub start: Date,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
    pub uid: String,
}

limited!(HouseEventsAllDayItem);
impl Limits for HouseEventsAllDayItem {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.title {
            length("title", one, 1, 200)?;
        }
        length("uid", &self.uid, 1, 64)?;
        pattern("uid", &self.uid, "^[A-Za-z0-9_-]+$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct HouseEventsTimedItem {
    pub end: Timestamp,
    pub start: Timestamp,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
    pub uid: String,
}

limited!(HouseEventsTimedItem);
impl Limits for HouseEventsTimedItem {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.title {
            length("title", one, 1, 200)?;
        }
        length("uid", &self.uid, 1, 64)?;
        pattern("uid", &self.uid, "^[A-Za-z0-9_-]+$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Household {
    pub id: Uuid,
    pub name: String,
    /// IANA zone name; the household day follows it
    #[serde(rename = "timeZone")]
    pub time_zone: String,
    pub version: i64,
}

limited!(Household);
impl Limits for Household {
    fn check(&self) -> Result<(), Invalid> {
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Inbox {
    pub items: Vec<InboxItem>,
    /// The TVs asking "Who's watching?" now (only those), with each child's TV time, to answer with answerTvPrompt.
    pub tvs: TvList,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InboxItem {
    pub child: InboxItemChild,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub detail: Option<String>,
    pub id: Uuid,
    pub kind: InboxItemKind,
    #[serde(
        rename = "minutesRequested",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub minutes_requested: Option<i64>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub points: Option<i64>,
    #[serde(rename = "submittedAt")]
    pub submitted_at: Timestamp,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InboxItemChild {
    pub color: ProfileColor,
    pub id: Uuid,
    pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum InboxItemKind {
    #[serde(rename = "completion")]
    Completion,
    #[serde(rename = "routine")]
    Routine,
    #[serde(rename = "redemption")]
    Redemption,
    #[serde(rename = "time_request")]
    TimeRequest,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct LearningActivity {
    #[serde(rename = "activityKey")]
    pub activity_key: String,
    #[serde(rename = "externalId")]
    pub external_id: String,
    /// The learning app; minecraft when left out
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub provider: Option<String>,
    #[serde(rename = "sourceEventId")]
    pub source_event_id: Uuid,
}

limited!(LearningActivity);
impl Limits for LearningActivity {
    fn check(&self) -> Result<(), Invalid> {
        length("activityKey", &self.activity_key, 1, 160)?;
        pattern("activityKey", &self.activity_key, "^\\S(.*\\S)?$")?;
        length("externalId", &self.external_id, 1, 255)?;
        pattern("externalId", &self.external_id, "^\\S(.*\\S)?$")?;
        if let Some(one) = &self.provider {
            pattern("provider", one, "^[a-z][a-z0-9_-]{0,79}$")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LearningAward {
    #[serde(rename = "activityKey")]
    pub activity_key: String,
    /// The child's balance now
    pub balance: i64,
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    pub id: Uuid,
    pub points: i64,
    #[serde(rename = "ruleVersion")]
    pub rule_version: i64,
    #[serde(rename = "sourceEventId")]
    pub source_event_id: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LearningLink {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(rename = "externalId")]
    pub external_id: String,
    pub id: Uuid,
    #[serde(rename = "linkedAt")]
    pub linked_at: Timestamp,
    pub provider: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListAdultsAnswer {
    pub items: Vec<Adult>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ListAwardRulesAnswer {
    pub rules: Vec<AwardRule>,
}

limited!(ListAwardRulesAnswer);
impl Limits for ListAwardRulesAnswer {
    fn check(&self) -> Result<(), Invalid> {
        count("rules", &self.rules, 0, 500)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListAwardRulesQuery {
    /// Include archived rules
    #[serde(default)]
    pub archived: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListChildrenAnswer {
    pub items: Vec<Child>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListChildrenQuery {
    #[serde(rename = "includeArchived", default)]
    pub include_archived: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListCredentialsAnswer {
    pub items: Vec<Credential>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ListLearningLinksAnswer {
    pub links: Vec<LearningLink>,
}

limited!(ListLearningLinksAnswer);
impl Limits for ListLearningLinksAnswer {
    fn check(&self) -> Result<(), Invalid> {
        count("links", &self.links, 0, 500)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListPhoneSessionsAnswer {
    pub items: Vec<PhoneSession>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListRecipesQuery {
    /// Include archived recipes
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub archived: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListRedemptionsAnswer {
    pub redemptions: Vec<RedemptionRow>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ListRedemptionsQuery {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub status: Option<RedemptionStatus>,
}

/// The parent who paired, made or added it, also one who was removed. Missing when nobody noted it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Maker {
    pub id: Uuid,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Me {
    pub adult: MeAdult,
    pub household: Household,
    /// When the adult last came through `/signin` in this session (for a phone and its web view,
    /// when the phone signed in). Operations with `x-recent-auth` need it to be at most 10 minutes ago.
    #[serde(rename = "signedInAt")]
    pub signed_in_at: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MeAdult {
    pub email: String,
    pub id: Uuid,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Meal {
    pub id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub note: Option<String>,
    #[serde(
        rename = "recipeId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub recipe_id: Option<Uuid>,
    pub slot: MealSlot,
    /// The recipe's title when recipeId is set
    pub title: String,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct MealDay {
    pub date: Date,
    pub meals: Vec<Meal>,
}

limited!(MealDay);
impl Limits for MealDay {
    fn check(&self) -> Result<(), Invalid> {
        count("meals", &self.meals, 0, 3)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum MealSlot {
    #[serde(rename = "breakfast")]
    Breakfast,
    #[serde(rename = "lunch")]
    Lunch,
    #[serde(rename = "dinner")]
    Dinner,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct MealWeek {
    pub days: Vec<MealDay>,
    #[serde(rename = "weekStart")]
    pub week_start: Date,
}

limited!(MealWeek);
impl Limits for MealWeek {
    fn check(&self) -> Result<(), Invalid> {
        count("days", &self.days, 7, 7)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewAwardRule {
    #[serde(rename = "activityKey")]
    pub activity_key: String,
    #[serde(rename = "dailyLimit")]
    pub daily_limit: i64,
    pub points: i64,
}

limited!(NewAwardRule);
impl Limits for NewAwardRule {
    fn check(&self) -> Result<(), Invalid> {
        length("activityKey", &self.activity_key, 1, 160)?;
        pattern("activityKey", &self.activity_key, "^\\S(.*\\S)?$")?;
        whole("dailyLimit", &self.daily_limit, 1, 1000000)?;
        whole("points", &self.points, 1, 1000000)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewCalendarLink {
    pub color: ProfileColor,
    pub name: String,
    #[serde(rename = "showOnDisplay")]
    pub show_on_display: bool,
    /// https or webcal
    pub url: String,
}

limited!(NewCalendarLink);
impl Limits for NewCalendarLink {
    fn check(&self) -> Result<(), Invalid> {
        length("name", &self.name, 1, 80)?;
        length("url", &self.url, 1, 2048)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewChore {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date: Option<Date>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub days: Option<Vec<i64>>,
    pub points: i64,
    pub title: String,
}

limited!(NewChore);
impl Limits for NewChore {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.days {
            count("days", one, 0, 7)?;
            unique("days", one)?;
            for one in one {
                whole("days", one, 0, 6)?;
            }
        }
        whole("points", &self.points, 0, 1000)?;
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewDisplay {
    pub code: String,
    /// Only the caller's own, such as the screen on their desk. Only such a display shows views that are `mine`.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub mine: Option<bool>,
    pub name: String,
    pub scopes: Vec<DisplayScope>,
}

limited!(NewDisplay);
impl Limits for NewDisplay {
    fn check(&self) -> Result<(), Invalid> {
        length("code", &self.code, 6, 16)?;
        length("name", &self.name, 1, 80)?;
        count("scopes", &self.scopes, 1, 5)?;
        unique("scopes", &self.scopes)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewGoogleCalendar {
    pub color: ProfileColor,
    #[serde(rename = "googleId")]
    pub google_id: String,
    pub name: String,
    #[serde(rename = "showOnDisplay")]
    pub show_on_display: bool,
}

limited!(NewGoogleCalendar);
impl Limits for NewGoogleCalendar {
    fn check(&self) -> Result<(), Invalid> {
        length("googleId", &self.google_id, 1, 1024)?;
        length("name", &self.name, 1, 80)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewHelpQuestion {
    pub text: String,
}

limited!(NewHelpQuestion);
impl Limits for NewHelpQuestion {
    fn check(&self) -> Result<(), Invalid> {
        length("text", &self.text, 1, 500)?;
        pattern("text", &self.text, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewHomeTile {
    pub key: String,
    pub kind: HomeTileKind,
    pub label: String,
}

limited!(NewHomeTile);
impl Limits for NewHomeTile {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        length("label", &self.label, 1, 40)?;
        pattern("label", &self.label, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewHouseCalendar {
    pub color: ProfileColor,
    pub key: String,
    pub name: String,
    #[serde(rename = "showOnDisplay")]
    pub show_on_display: bool,
}

limited!(NewHouseCalendar);
impl Limits for NewHouseCalendar {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        length("name", &self.name, 1, 80)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewLearningLink {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(rename = "externalId")]
    pub external_id: String,
    pub provider: String,
}

limited!(NewLearningLink);
impl Limits for NewLearningLink {
    fn check(&self) -> Result<(), Invalid> {
        length("externalId", &self.external_id, 1, 255)?;
        pattern("externalId", &self.external_id, "^\\S(.*\\S)?$")?;
        pattern("provider", &self.provider, "^[a-z][a-z0-9_-]{0,79}$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewRecipe {
    pub ingredients: Vec<String>,
    pub servings: i64,
    pub steps: Vec<String>,
    pub title: String,
}

limited!(NewRecipe);
impl Limits for NewRecipe {
    fn check(&self) -> Result<(), Invalid> {
        count("ingredients", &self.ingredients, 0, 40)?;
        for one in &self.ingredients {
            length("ingredients", one, 1, 200)?;
            pattern("ingredients", one, "\\S")?;
        }
        whole("servings", &self.servings, 1, 100)?;
        count("steps", &self.steps, 0, 40)?;
        for one in &self.steps {
            length("steps", one, 1, 2000)?;
            pattern("steps", one, "\\S")?;
        }
        length("title", &self.title, 1, 160)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewReward {
    pub cost: i64,
    pub kind: NewRewardKind,
    /// Required for screen_time, refused otherwise
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub minutes: Option<i64>,
    /// For screen_time, which screen (ipad when absent); refused otherwise
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub target: Option<Target>,
    pub title: String,
}

limited!(NewReward);
impl Limits for NewReward {
    fn check(&self) -> Result<(), Invalid> {
        whole("cost", &self.cost, 1, 100000)?;
        if let Some(one) = &self.minutes {
            whole("minutes", one, 1, 1440)?;
        }
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum NewRewardKind {
    #[serde(rename = "item")]
    Item,
    #[serde(rename = "screen_time")]
    ScreenTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewRoutine {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub days: Option<Vec<i64>>,
    pub points: i64,
    pub steps: Vec<String>,
    pub title: String,
}

limited!(NewRoutine);
impl Limits for NewRoutine {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.days {
            count("days", one, 0, 7)?;
            unique("days", one)?;
            for one in one {
                whole("days", one, 0, 6)?;
            }
        }
        whole("points", &self.points, 0, 1000)?;
        count("steps", &self.steps, 1, 20)?;
        for one in &self.steps {
            length("steps", one, 1, 80)?;
            pattern("steps", one, "\\S")?;
        }
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewTv {
    pub name: String,
    #[serde(
        rename = "openHours",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub open_hours: Option<Option<OpenHours>>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub room: Option<Option<String>>,
}

limited!(NewTv);
impl Limits for NewTv {
    fn check(&self) -> Result<(), Invalid> {
        length("name", &self.name, 1, 80)?;
        pattern("name", &self.name, "\\S")?;
        if let Some(Some(one)) = &self.room {
            length("room", one, 1, 80)?;
            pattern("room", one, "\\S")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct NewView {
    pub cards: Vec<ViewCard>,
    /// Only the caller sees it, and only their own display shows it. It stays that way.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub mine: Option<bool>,
    pub name: String,
}

limited!(NewView);
impl Limits for NewView {
    fn check(&self) -> Result<(), Invalid> {
        count("cards", &self.cards, 1, 24)?;
        length("name", &self.name, 1, 80)?;
        pattern("name", &self.name, "\\S")?;
        Ok(())
    }
}

/// One daily window, household time, when the TV is simply online. An end before the start runs into the next morning. days are the days it starts on; omitted, every day.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct OpenHours {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub days: Option<Vec<Weekday>>,
    pub end: String,
    pub start: String,
}

limited!(OpenHours);
impl Limits for OpenHours {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.days {
            count("days", one, 1, 7)?;
            unique("days", one)?;
        }
        pattern("end", &self.end, "^([01][0-9]|2[0-3]):[0-5][0-9]$")?;
        pattern("start", &self.start, "^([01][0-9]|2[0-3]):[0-5][0-9]$")?;
        Ok(())
    }
}

/// Every TV (all) or the ones listed, not both, for 1 hour, 2 hours or until midnight
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct OpenTvs {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub all: Option<bool>,
    pub duration: OpenTvsDuration,
    #[serde(
        rename = "tvIds",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub tv_ids: Option<Vec<Uuid>>,
}

limited!(OpenTvs);
impl Limits for OpenTvs {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.tv_ids {
            count("tvIds", one, 1, 50)?;
            unique("tvIds", one)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum OpenTvsDuration {
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "2h")]
    H2,
    #[serde(rename = "all_day")]
    AllDay,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OpenedTv {
    pub id: Uuid,
    pub name: String,
    #[serde(rename = "openClosesAt", deserialize_with = "or_null")]
    pub open_closes_at: Option<Timestamp>,
    #[serde(rename = "openUntil", deserialize_with = "or_null")]
    pub open_until: Option<Timestamp>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OpenedTvs {
    #[serde(rename = "endedSessions")]
    pub ended_sessions: Vec<TvSession>,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    pub tvs: Vec<OpenedTv>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OutdatedCalendar {
    pub calendar: CalendarRef,
    /// When its events were last brought up to date; missing when never
    #[serde(
        rename = "lastSyncAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_sync_at: Option<Timestamp>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pairing {
    /// Six letters and digits, without 0, O, 1, I or L
    pub code: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PairingWait {
    pub status: PairingWaitStatus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PairingWaitStatus {
    #[serde(rename = "waiting")]
    Waiting,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PhoneNotification {
    /// In this order. None when there is nothing to answer, or only in the app
    pub buttons: Vec<PhoneNotificationButton>,
    pub text: String,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PhoneNotificationButton {
    /// Who watches, with `watch_child` only
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    /// `approve` and `send_back` answer with approveInboxItem and rejectInboxItem, `time_…` with answerInboxItem, and `watch_…` with answerTvPrompt. An app leaves out one that it doesn't know.
    pub does: PhoneNotificationButtonDoes,
    pub title: String,
}

/// `approve` and `send_back` answer with approveInboxItem and rejectInboxItem, `time_…` with answerInboxItem, and `watch_…` with answerTvPrompt. An app leaves out one that it doesn't know.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PhoneNotificationButtonDoes {
    #[serde(rename = "approve")]
    Approve,
    #[serde(rename = "send_back")]
    SendBack,
    #[serde(rename = "time_30min")]
    Time30min,
    #[serde(rename = "time_1h")]
    Time1h,
    #[serde(rename = "time_all_day")]
    TimeAllDay,
    #[serde(rename = "time_no")]
    TimeNo,
    #[serde(rename = "watch_parents")]
    WatchParents,
    #[serde(rename = "watch_child")]
    WatchChild,
    #[serde(rename = "watch_not_now")]
    WatchNotNow,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PhoneSelf {
    pub me: Me,
    /// While in the future, this adult's phones get no alerts (silent updates still arrive)
    #[serde(rename = "pushMutedUntil", deserialize_with = "or_null")]
    pub push_muted_until: Option<Timestamp>,
    pub session: PhoneSession,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PhoneSession {
    #[serde(rename = "adultId")]
    pub adult_id: Uuid,
    #[serde(rename = "adultName")]
    pub adult_name: String,
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    /// This is the phone making the request, itself or in its app's web view
    pub current: bool,
    #[serde(rename = "expiresAt")]
    pub expires_at: Timestamp,
    pub id: Uuid,
    /// Coarse (within 5 minutes); null until first used
    #[serde(rename = "lastUsedAt", deserialize_with = "or_null")]
    pub last_used_at: Option<Timestamp>,
    pub name: String,
    /// The phone gets pushes
    #[serde(rename = "pushRegistered")]
    pub push_registered: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct PhoneSignInBody {
    /// The one-time code from the redirect
    pub code: String,
    #[serde(rename = "deviceName")]
    pub device_name: String,
    /// The text behind the challenge, 32 random bytes in base64url, made by the app for this sign-in
    pub verifier: String,
}

limited!(PhoneSignInBody);
impl Limits for PhoneSignInBody {
    fn check(&self) -> Result<(), Invalid> {
        pattern("code", &self.code, "^[A-Za-z0-9_-]{43}$")?;
        length("deviceName", &self.device_name, 1, 80)?;
        pattern("verifier", &self.verifier, "^[A-Za-z0-9_-]{43}$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PhoneSignedIn {
    pub me: Me,
    pub session: PhoneSession,
    /// The `ocp_` bearer secret; shown once
    pub token: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Platform {
    #[serde(rename = "ios")]
    Ios,
    #[serde(rename = "android")]
    Android,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProfileColor {
    #[serde(rename = "rose")]
    Rose,
    #[serde(rename = "sage")]
    Sage,
    #[serde(rename = "sky")]
    Sky,
    #[serde(rename = "butter")]
    Butter,
    #[serde(rename = "lilac")]
    Lilac,
    #[serde(rename = "peach")]
    Peach,
    #[serde(rename = "teal")]
    Teal,
    #[serde(rename = "sand")]
    Sand,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PushMute {
    /// Alerts are paused until then; null when they are on
    #[serde(rename = "mutedUntil", deserialize_with = "or_null")]
    pub muted_until: Option<Timestamp>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PushRegistered {
    pub environment: PushRegisteredEnvironment,
    #[serde(rename = "registeredAt")]
    pub registered_at: Timestamp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PushRegisteredEnvironment {
    #[serde(rename = "development")]
    Development,
    #[serde(rename = "production")]
    Production,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct PushRegistration {
    /// When this install of the app stops opening, if the app knows: its provisioning profile ends, or its TestFlight build does. Left out, or a time that can't be right, means that nobody is warned.
    #[serde(
        rename = "appEndsAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub app_ends_at: Option<Timestamp>,
    /// The APNs environment the app was built for
    pub environment: PushRegistrationEnvironment,
    /// The APNs device token in hex
    pub token: String,
}

limited!(PushRegistration);
impl Limits for PushRegistration {
    fn check(&self) -> Result<(), Invalid> {
        pattern("token", &self.token, "^[A-Fa-f0-9]{64,200}$")?;
        Ok(())
    }
}

/// The APNs environment the app was built for
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PushRegistrationEnvironment {
    #[serde(rename = "development")]
    Development,
    #[serde(rename = "production")]
    Production,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Recipe {
    pub archived: bool,
    pub id: Uuid,
    pub ingredients: Vec<String>,
    pub servings: i64,
    pub steps: Vec<String>,
    pub title: String,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RecipeEdit {
    pub archived: bool,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub ingredients: Vec<String>,
    pub servings: i64,
    pub steps: Vec<String>,
    pub title: String,
}

limited!(RecipeEdit);
impl Limits for RecipeEdit {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        count("ingredients", &self.ingredients, 0, 40)?;
        for one in &self.ingredients {
            length("ingredients", one, 1, 200)?;
            pattern("ingredients", one, "\\S")?;
        }
        whole("servings", &self.servings, 1, 100)?;
        count("steps", &self.steps, 0, 40)?;
        for one in &self.steps {
            length("steps", one, 1, 2000)?;
            pattern("steps", one, "\\S")?;
        }
        length("title", &self.title, 1, 160)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RecipeList {
    pub recipes: Vec<RecipeSummary>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RecipeSummary {
    pub archived: bool,
    pub id: Uuid,
    pub servings: i64,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordScreenTimeEventsAnswer {
    pub recorded: Vec<Uuid>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RecordScreenTimeEventsBody {
    pub events: Vec<RecordScreenTimeEventsBodyEventsItem>,
}

limited!(RecordScreenTimeEventsBody);
impl Limits for RecordScreenTimeEventsBody {
    fn check(&self) -> Result<(), Invalid> {
        count("events", &self.events, 1, 50)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RecordScreenTimeEventsBodyEventsItem {
    pub id: Uuid,
    pub kind: RecordScreenTimeEventsBodyEventsItemKind,
    #[serde(rename = "secondsAgo")]
    pub seconds_ago: i64,
}

limited!(RecordScreenTimeEventsBodyEventsItem);
impl Limits for RecordScreenTimeEventsBodyEventsItem {
    fn check(&self) -> Result<(), Invalid> {
        whole("secondsAgo", &self.seconds_ago, 0, 604800)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum RecordScreenTimeEventsBodyEventsItemKind {
    #[serde(rename = "one_more_minute")]
    OneMoreMinute,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RedeemRewardBody {
    /// The cost that the page showed. If the reward costs something else now, nothing is spent
    #[serde(
        rename = "expectedCost",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub expected_cost: Option<i64>,
    #[serde(rename = "rewardId")]
    pub reward_id: Uuid,
}

limited!(RedeemRewardBody);
impl Limits for RedeemRewardBody {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.expected_cost {
            whole("expectedCost", one, 1, 100000)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Redemption {
    pub id: Uuid,
    pub status: RedemptionStatus,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RedemptionChild {
    pub color: ProfileColor,
    pub id: Uuid,
    pub name: String,
}

/// A redemption as an adult sees it. approved is waiting to be given; fulfilled has been given. 30 days after it is over, only the `day` is left of its times.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct RedemptionRow {
    /// Whether cancelRedemption can take it back: approved, or given screen time with its own record of the time. Imported screen time has none (its time is in the child's balance), so it isn't. Time already all used is refused too (usedMinutes).
    pub cancellable: bool,
    #[serde(
        rename = "cancelledAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub cancelled_at: Option<Timestamp>,
    pub child: RedemptionChild,
    pub cost: i64,
    /// The household's day of the last of these
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub day: Option<Date>,
    #[serde(
        rename = "fulfilledAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub fulfilled_at: Option<Timestamp>,
    pub id: Uuid,
    /// Screen time bought
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub minutes: Option<i64>,
    /// Points given back (a rejection or a cancellation)
    #[serde(rename = "refundedPoints")]
    pub refunded_points: i64,
    #[serde(
        rename = "requestedAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub requested_at: Option<Timestamp>,
    pub status: RedemptionStatus,
    /// For screen time, which screen
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub target: Option<Target>,
    /// A year after it is over only general words
    pub title: String,
    /// Screen time used so far, rounded up. On a TV that is running, up to now
    #[serde(
        rename = "usedMinutes",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub used_minutes: Option<i64>,
    pub version: i64,
}

limited!(RedemptionRow);
impl Limits for RedemptionRow {
    fn check(&self) -> Result<(), Invalid> {
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum RedemptionStatus {
    #[serde(rename = "pending")]
    Pending,
    #[serde(rename = "approved")]
    Approved,
    #[serde(rename = "fulfilled")]
    Fulfilled,
    #[serde(rename = "rejected")]
    Rejected,
    #[serde(rename = "cancelled")]
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RejectInboxItemBody {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reason: Option<String>,
}

limited!(RejectInboxItemBody);
impl Limits for RejectInboxItemBody {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.reason {
            length("reason", one, 1, 200)?;
            pattern("reason", one, "\\S")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RemoveAdultQuery {
    /// Also remove the wall displays, children's devices, keys and calendar links that they paired, made or added (`madeBy`)
    #[serde(rename = "withMade", default)]
    pub with_made: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct RemoveCalendarQuery {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
}

limited!(RemoveCalendarQuery);
impl Limits for RemoveCalendarQuery {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ReversePointsBody {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reason: Option<String>,
}

limited!(ReversePointsBody);
impl Limits for ReversePointsBody {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.reason {
            length("reason", one, 1, 200)?;
            pattern("reason", one, "\\S")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Reward {
    pub available: bool,
    pub cost: i64,
    pub id: Uuid,
    pub kind: RewardKind,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub minutes: Option<i64>,
    /// For screen_time, which screen
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub target: Option<Target>,
    pub title: String,
    pub version: i64,
}

limited!(Reward);
impl Limits for Reward {
    fn check(&self) -> Result<(), Invalid> {
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RewardEdit {
    /// false hides it from children
    pub available: bool,
    pub cost: i64,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub kind: RewardEditKind,
    /// Required for screen_time, refused otherwise
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub minutes: Option<i64>,
    /// For screen_time, which screen (unchanged when absent); refused otherwise
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub target: Option<Target>,
    pub title: String,
}

limited!(RewardEdit);
impl Limits for RewardEdit {
    fn check(&self) -> Result<(), Invalid> {
        whole("cost", &self.cost, 1, 100000)?;
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        if let Some(one) = &self.minutes {
            whole("minutes", one, 1, 1440)?;
        }
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum RewardEditKind {
    #[serde(rename = "item")]
    Item,
    #[serde(rename = "screen_time")]
    ScreenTime,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum RewardKind {
    #[serde(rename = "item")]
    Item,
    #[serde(rename = "screen_time")]
    ScreenTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Rewards {
    pub rewards: Vec<Reward>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Routine {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    pub days: Vec<i64>,
    pub id: Uuid,
    pub points: i64,
    pub steps: Vec<RoutineStepsItem>,
    pub title: String,
    pub version: i64,
}

limited!(Routine);
impl Limits for Routine {
    fn check(&self) -> Result<(), Invalid> {
        count("days", &self.days, 0, 7)?;
        unique("days", &self.days)?;
        for one in &self.days {
            whole("days", one, 0, 6)?;
        }
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RoutineEdit {
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    pub days: Vec<i64>,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub points: i64,
    /// In order. A step with the id of one of this routine's steps keeps it (a tick today stays); one without is new; any left out are removed.
    pub steps: Vec<RoutineEditStepsItem>,
    pub title: String,
}

limited!(RoutineEdit);
impl Limits for RoutineEdit {
    fn check(&self) -> Result<(), Invalid> {
        count("days", &self.days, 0, 7)?;
        unique("days", &self.days)?;
        for one in &self.days {
            whole("days", one, 0, 6)?;
        }
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        whole("points", &self.points, 0, 1000)?;
        count("steps", &self.steps, 1, 20)?;
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct RoutineEditStepsItem {
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub id: Option<Uuid>,
    pub title: String,
}

limited!(RoutineEditStepsItem);
impl Limits for RoutineEditStepsItem {
    fn check(&self) -> Result<(), Invalid> {
        length("title", &self.title, 1, 80)?;
        pattern("title", &self.title, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RoutineStepsItem {
    pub id: Uuid,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ScreenTime {
    #[serde(
        rename = "allowedHours",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub allowed_hours: Option<AllowedHours>,
    /// Banked, not yet spent
    #[serde(rename = "bankedSeconds")]
    pub banked_seconds: i64,
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    /// Banked time with some left, oldest first (spent in this order); the oldest 200, while bankedSeconds is the whole bank
    pub credits: Vec<Credit>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub ending: Option<Ending>,
    #[serde(
        rename = "hoursNow",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub hours_now: Option<HoursNow>,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    #[serde(
        rename = "timeRequest",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub time_request: Option<TimeRequest>,
    /// When the device locks, the end of the run of windows covering now without those that are `ending`; absent while locked
    #[serde(
        rename = "unlockedUntil",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub unlocked_until: Option<Timestamp>,
    #[serde(rename = "webFilter")]
    pub web_filter: WebFilter,
    /// Running and queued windows, in order
    pub windows: Vec<Window>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetAllowedHoursBody {
    #[serde(rename = "allowedHours", deserialize_with = "or_null")]
    pub allowed_hours: Option<AllowedHours>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct SetLockMessageBody {
    /// 1–200 characters after trimming; null goes back to the default
    #[serde(rename = "lockMessage", deserialize_with = "or_null")]
    pub lock_message: Option<String>,
}

limited!(SetLockMessageBody);
impl Limits for SetLockMessageBody {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.lock_message {
            length("lockMessage", one, 1, 200)?;
        }
        Ok(())
    }
}

/// Exactly one of recipeId and title.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct SetMeal {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub note: Option<String>,
    #[serde(
        rename = "recipeId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub recipe_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
}

limited!(SetMeal);
impl Limits for SetMeal {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 0, 2147483647)?;
        if let Some(one) = &self.note {
            length("note", one, 1, 200)?;
            pattern("note", one, "\\S")?;
        }
        if let Some(one) = &self.title {
            length("title", one, 1, 160)?;
            pattern("title", one, "\\S")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SetPushMuteBody {
    /// When alerts come back; null turns them back on now
    #[serde(deserialize_with = "or_null")]
    pub until: Option<Timestamp>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SinceSwitch {
    /// Without those who were archived, have the same as before and wait for nothing
    pub children: Vec<SinceSwitchChild>,
    /// The first household day that counts here
    #[serde(rename = "firstDay")]
    pub first_day: Date,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SinceSwitchChild {
    /// They asked for more iPad time and have no answer yet. Nothing was given for it
    #[serde(rename = "asksForTime")]
    pub asks_for_time: bool,
    /// Chores and routines finished here, the newest day first: of the last seven days, and however old they are those that wait for a parent, and those with a date of their own, because they are still open in the app from before
    pub done: Vec<DoneHere>,
    pub id: Uuid,
    #[serde(rename = "ipadSeconds")]
    pub ipad_seconds: ThenAndNow,
    /// Added here, so the app from before doesn't know them
    #[serde(rename = "isNew")]
    pub is_new: bool,
    pub name: String,
    pub points: ThenAndNow,
    /// Rewards that were asked for or bought here and not handed over yet, however old they are. Their cost is off the points already
    pub rewards: Vec<SinceSwitchChildRewardsItem>,
    /// iPad or TV time runs right now, so the numbers still change
    pub running: bool,
    #[serde(rename = "tvSeconds")]
    pub tv_seconds: ThenAndNow,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SinceSwitchChildRewardsItem {
    /// False while it waits for a parent's answer
    pub approved: bool,
    pub cost: i64,
    pub title: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Spend {
    /// Allowed hours cut it short; the rest stays banked
    pub clipped: bool,
    #[serde(rename = "endsAt")]
    pub ends_at: Timestamp,
    pub seconds: i64,
    #[serde(rename = "startsAt")]
    pub starts_at: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SpendResult {
    #[serde(rename = "screenTime")]
    pub screen_time: ScreenTime,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub spend: Option<Spend>,
    /// For TV time given (target tv), the child's TV time now
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub tv: Option<ChildTv>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct SpendScreenTimeBody {
    pub minutes: i64,
}

limited!(SpendScreenTimeBody);
impl Limits for SpendScreenTimeBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("minutes", &self.minutes, 1, 240)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartTvSession {
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    pub watcher: StartTvSessionWatcher,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum StartTvSessionWatcher {
    #[serde(rename = "parents")]
    Parents,
    #[serde(rename = "child")]
    Child,
}

/// Which screen the minutes are for (ipad when absent)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Target {
    #[serde(rename = "ipad")]
    Ipad,
    #[serde(rename = "tv")]
    Tv,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ThenAndNow {
    pub now: i64,
    /// What they brought along
    pub then: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TimeChoice {
    #[serde(rename = "30min")]
    Min30,
    #[serde(rename = "1h")]
    H1,
    #[serde(rename = "all_day")]
    AllDay,
    #[serde(rename = "no")]
    No,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TimeRequest {
    #[serde(rename = "askedAt")]
    pub asked_at: Timestamp,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub choice: Option<TimeChoice>,
    #[serde(
        rename = "decidedAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub decided_at: Option<Timestamp>,
    /// When a yes ends
    #[serde(
        rename = "grantedUntil",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub granted_until: Option<Timestamp>,
    pub id: Uuid,
    pub state: TimeRequestState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TimeRequestState {
    #[serde(rename = "pending")]
    Pending,
    #[serde(rename = "approved")]
    Approved,
    #[serde(rename = "declined")]
    Declined,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Today {
    pub children: Vec<TodayChild>,
    #[serde(rename = "householdDay")]
    pub household_day: Date,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    /// The family's first day here. Only there before it, while nothing can be ticked and nothing open is listed.
    #[serde(
        rename = "startsOn",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub starts_on: Option<Date>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TodayChild {
    pub child: TodayChildChild,
    pub groups: Vec<TodayGroup>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TodayChildChild {
    pub color: ProfileColor,
    pub completed: i64,
    #[serde(rename = "earnedToday")]
    pub earned_today: i64,
    pub id: Uuid,
    pub name: String,
    pub points: i64,
    pub total: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TodayGroup {
    pub done: bool,
    pub id: Uuid,
    pub items: Vec<TodayItem>,
    pub kind: TodayGroupKind,
    /// Finished, waiting for an adult's approval
    pub pending: bool,
    /// A short note, such as "3 points"
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub status: Option<String>,
    pub title: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TodayGroupKind {
    #[serde(rename = "routine")]
    Routine,
    #[serde(rename = "chores")]
    Chores,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct TodayItem {
    /// The day it is for, when that is before today, such as the date of a chore that was missed
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub date: Option<Date>,
    pub id: Uuid,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub points: Option<i64>,
    #[serde(
        rename = "rejectedReason",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub rejected_reason: Option<String>,
    pub state: TodayItemState,
    pub title: String,
}

limited!(TodayItem);
impl Limits for TodayItem {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.rejected_reason {
            length("rejectedReason", one, 0, 200)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TodayItemState {
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "pending")]
    Pending,
    #[serde(rename = "complete")]
    Complete,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct Tv {
    pub id: Uuid,
    /// Made with the TV, never changed, and never used again for another one. The house calls the TV by it
    pub key: String,
    pub name: String,
    #[serde(rename = "openHours", deserialize_with = "or_null")]
    pub open_hours: Option<OpenHours>,
    pub power: TvPower,
    #[serde(rename = "powerChangedAt", deserialize_with = "or_null")]
    pub power_changed_at: Option<Timestamp>,
    #[serde(deserialize_with = "or_null")]
    pub room: Option<String>,
    pub version: i64,
}

limited!(Tv);
impl Limits for Tv {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct TvAllowance {
    pub key: String,
    #[serde(rename = "secondsRemaining")]
    pub seconds_remaining: i64,
}

limited!(TvAllowance);
impl Limits for TvAllowance {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        whole("secondsRemaining", &self.seconds_remaining, 1, 300)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvAllowances {
    pub allowances: Vec<TvAllowance>,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvAsked {
    pub asking: bool,
    /// Already on (a session) or open
    pub on: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct TvAttempt {
    pub key: String,
    #[serde(rename = "lastSeenAt")]
    pub last_seen_at: Timestamp,
}

limited!(TvAttempt);
impl Limits for TvAttempt {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct TvAttemptResult {
    pub key: String,
    pub state: TvAttemptResultState,
}

limited!(TvAttemptResult);
impl Limits for TvAttemptResult {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvAttemptResultState {
    #[serde(rename = "requested")]
    Requested,
    #[serde(rename = "pending")]
    Pending,
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "suppressed")]
    Suppressed,
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvAttemptResults {
    pub results: Vec<TvAttemptResult>,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct TvAttempts {
    pub attempts: Vec<TvAttempt>,
}

limited!(TvAttempts);
impl Limits for TvAttempts {
    fn check(&self) -> Result<(), Invalid> {
        count("attempts", &self.attempts, 1, 50)?;
        Ok(())
    }
}

/// A live child as "Turn on for…" and "Who's watching?" offer them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvChild {
    /// canWatch, not watching, and has a paired device to start it from
    #[serde(rename = "canStartOwn")]
    pub can_start_own: bool,
    /// Has more than a minute of TV time, is inside their hours and isn't watching a TV
    #[serde(rename = "canWatch")]
    pub can_watch: bool,
    #[serde(rename = "childId")]
    pub child_id: Uuid,
    pub color: ProfileColor,
    /// The child's allowed hours now; null with no rule
    #[serde(deserialize_with = "or_null")]
    pub hours: Option<WindowStatus>,
    pub name: String,
    #[serde(rename = "tvSecondsRemaining")]
    pub tv_seconds_remaining: i64,
    #[serde(rename = "watchingTvId", deserialize_with = "or_null")]
    pub watching_tv_id: Option<Uuid>,
}

/// TV time with some left
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvCredit {
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    /// The parent who gave it, by name
    #[serde(
        rename = "grantedBy",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub granted_by: Option<String>,
    pub id: Uuid,
    /// What it was given as
    pub minutes: i64,
    #[serde(
        rename = "redemptionId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub redemption_id: Option<Uuid>,
    #[serde(
        rename = "rewardTitle",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub reward_title: Option<String>,
    /// What it holds
    pub seconds: i64,
    /// A reward bought with points, or a parent's grant
    pub source: TvCreditSource,
    #[serde(rename = "usedSeconds")]
    pub used_seconds: i64,
}

/// A reward bought with points, or a parent's grant
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvCreditSource {
    #[serde(rename = "redemption")]
    Redemption,
    #[serde(rename = "grant")]
    Grant,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct TvEdit {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub name: String,
    #[serde(rename = "openHours", deserialize_with = "or_null")]
    pub open_hours: Option<OpenHours>,
    #[serde(deserialize_with = "or_null")]
    pub room: Option<String>,
}

limited!(TvEdit);
impl Limits for TvEdit {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        length("name", &self.name, 1, 80)?;
        pattern("name", &self.name, "\\S")?;
        if let Some(one) = &self.room {
            length("room", one, 1, 80)?;
            pattern("room", one, "\\S")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvHistory {
    pub openings: Vec<TvOpening>,
    pub sessions: Vec<TvSession>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvList {
    pub children: Vec<TvChild>,
    #[serde(rename = "serverTime")]
    pub server_time: Timestamp,
    pub tvs: Vec<TvState>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvOpening {
    pub action: TvOpeningAction,
    pub at: Timestamp,
    #[serde(rename = "byName", deserialize_with = "or_null")]
    pub by_name: Option<String>,
    #[serde(rename = "endedSessionId", deserialize_with = "or_null")]
    pub ended_session_id: Option<Uuid>,
    pub id: Uuid,
    #[serde(rename = "tvId")]
    pub tv_id: Uuid,
    #[serde(rename = "tvName")]
    pub tv_name: String,
    #[serde(deserialize_with = "or_null")]
    pub until: Option<Timestamp>,
    #[serde(rename = "viaAssistant")]
    pub via_assistant: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvOpeningAction {
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "extend")]
    Extend,
    #[serde(rename = "close")]
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvPower {
    #[serde(rename = "on")]
    On,
    #[serde(rename = "off")]
    Off,
    #[serde(rename = "unknown")]
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct TvPowerReport {
    pub key: String,
    #[serde(
        rename = "lastChanged",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_changed: Option<Timestamp>,
    /// The media_player state (on, playing, buffering, idle, paused, off, standby, unavailable, …)
    pub state: String,
}

limited!(TvPowerReport);
impl Limits for TvPowerReport {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        length("state", &self.state, 0, 32)?;
        pattern("state", &self.state, "^[a-z_]{1,32}$")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvPowerResult {
    pub asking: bool,
    pub online: bool,
    pub power: TvPower,
    #[serde(rename = "tvId")]
    pub tv_id: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct TvPrompt {
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    pub id: Uuid,
    pub source: TvPromptSource,
    pub version: i64,
}

limited!(TvPrompt);
impl Limits for TvPrompt {
    fn check(&self) -> Result<(), Invalid> {
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct TvPromptAnswer {
    pub answer: TvPromptAnswerAnswer,
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
}

limited!(TvPromptAnswer);
impl Limits for TvPromptAnswer {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvPromptAnswerAnswer {
    #[serde(rename = "parents")]
    Parents,
    #[serde(rename = "child")]
    Child,
    #[serde(rename = "not_now")]
    NotNow,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvPromptAnswered {
    pub prompt: TvPromptAnsweredPrompt,
    #[serde(deserialize_with = "or_null")]
    pub session: Option<TvSession>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct TvPromptAnsweredPrompt {
    pub id: Uuid,
    pub state: TvPromptAnsweredPromptState,
    pub version: i64,
}

limited!(TvPromptAnsweredPrompt);
impl Limits for TvPromptAnsweredPrompt {
    fn check(&self) -> Result<(), Invalid> {
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvPromptAnsweredPromptState {
    #[serde(rename = "answered")]
    Answered,
    #[serde(rename = "dismissed")]
    Dismissed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvPromptSource {
    #[serde(rename = "home_assistant")]
    HomeAssistant,
    #[serde(rename = "router")]
    Router,
    #[serde(rename = "display")]
    Display,
    #[serde(rename = "adult")]
    Adult,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TvSession {
    #[serde(rename = "childId", deserialize_with = "or_null")]
    pub child_id: Option<Uuid>,
    #[serde(rename = "childName", deserialize_with = "or_null")]
    pub child_name: Option<String>,
    #[serde(rename = "endReason", deserialize_with = "or_null")]
    pub end_reason: Option<TvSessionEndReason>,
    #[serde(rename = "endedAt", deserialize_with = "or_null")]
    pub ended_at: Option<Timestamp>,
    /// A running session's end at the latest (parents, the 4-hour safety cap)
    #[serde(rename = "endsAt", deserialize_with = "or_null")]
    pub ends_at: Option<Timestamp>,
    /// The child's allowed hours end it before their time runs out
    #[serde(rename = "endsWithHours")]
    pub ends_with_hours: bool,
    pub id: Uuid,
    #[serde(rename = "secondsRemaining", deserialize_with = "or_null")]
    pub seconds_remaining: Option<i64>,
    #[serde(rename = "startedAt")]
    pub started_at: Timestamp,
    #[serde(rename = "tvId")]
    pub tv_id: Uuid,
    #[serde(rename = "tvName")]
    pub tv_name: String,
    #[serde(rename = "watchedSeconds")]
    pub watched_seconds: i64,
    pub watcher: TvSessionWatcher,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvSessionEndReason {
    #[serde(rename = "tv_off")]
    TvOff,
    #[serde(rename = "time_up")]
    TimeUp,
    #[serde(rename = "parent_ended")]
    ParentEnded,
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "open_hours")]
    OpenHours,
    #[serde(rename = "parent_override")]
    ParentOverride,
    #[serde(rename = "house_silent")]
    HouseSilent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvSessionWatcher {
    #[serde(rename = "parents")]
    Parents,
    #[serde(rename = "child")]
    Child,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct TvState {
    pub id: Uuid,
    /// Made with the TV, never changed, and never used again for another one. The house calls the TV by it
    pub key: String,
    pub name: String,
    /// Online without a session (open hours, or opened by a parent)
    pub open: bool,
    /// When the open TV is gated again; null while gated
    #[serde(rename = "openClosesAt", deserialize_with = "or_null")]
    pub open_closes_at: Option<Timestamp>,
    #[serde(rename = "openHours", deserialize_with = "or_null")]
    pub open_hours: Option<OpenHours>,
    #[serde(rename = "openHoursNow", deserialize_with = "or_null")]
    pub open_hours_now: Option<WindowStatus>,
    #[serde(rename = "openReason", deserialize_with = "or_null")]
    pub open_reason: Option<TvStateOpenReason>,
    /// A parent's "Open TVs" end, while one is active
    #[serde(rename = "openUntil", deserialize_with = "or_null")]
    pub open_until: Option<Timestamp>,
    pub power: TvPower,
    #[serde(rename = "powerChangedAt", deserialize_with = "or_null")]
    pub power_changed_at: Option<Timestamp>,
    #[serde(deserialize_with = "or_null")]
    pub prompt: Option<TvPrompt>,
    #[serde(deserialize_with = "or_null")]
    pub room: Option<String>,
    #[serde(deserialize_with = "or_null")]
    pub session: Option<TvSession>,
    pub version: i64,
}

limited!(TvState);
impl Limits for TvState {
    fn check(&self) -> Result<(), Invalid> {
        length("key", &self.key, 1, 64)?;
        pattern("key", &self.key, "^[a-z0-9][a-z0-9_.-]*$")?;
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TvStateOpenReason {
    #[serde(rename = "open_hours")]
    OpenHours,
    #[serde(rename = "parent")]
    Parent,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct UpdateChildBody {
    pub archived: bool,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub name: String,
}

limited!(UpdateChildBody);
impl Limits for UpdateChildBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        length("name", &self.name, 1, 40)?;
        pattern("name", &self.name, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct UpdateDeviceBody {
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub name: Option<String>,
}

limited!(UpdateDeviceBody);
impl Limits for UpdateDeviceBody {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.name {
            length("name", one, 1, 80)?;
        }
        enough(0, &[self.child_id.is_some(), self.name.is_some()], 1)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct UpdateHouseholdBody {
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub name: Option<String>,
    /// An IANA zone name (`time_zone_unknown` otherwise)
    #[serde(
        rename = "timeZone",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub time_zone: Option<String>,
}

limited!(UpdateHouseholdBody);
impl Limits for UpdateHouseholdBody {
    fn check(&self) -> Result<(), Invalid> {
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        if let Some(one) = &self.name {
            length("name", one, 1, 80)?;
            pattern("name", one, "\\S")?;
        }
        if let Some(one) = &self.time_zone {
            length("timeZone", one, 1, 64)?;
        }
        enough(1, &[self.name.is_some(), self.time_zone.is_some()], 2)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct View {
    pub cards: Vec<ViewCard>,
    pub id: Uuid,
    /// It is the caller's own
    pub mine: bool,
    pub name: String,
    pub version: i64,
}

limited!(View);
impl Limits for View {
    fn check(&self) -> Result<(), Invalid> {
        count("cards", &self.cards, 1, 24)?;
        whole("version", &self.version, 1, 2147483647)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ViewCard {
    /// Only for `today`, one child's day. Without it all children's.
    #[serde(
        rename = "childId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub child_id: Option<Uuid>,
    /// Only for `house`, and required there
    #[serde(
        rename = "houseCardId",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub house_card_id: Option<String>,
    pub kind: CardKind,
    pub size: CardSize,
}

limited!(ViewCard);
impl Limits for ViewCard {
    fn check(&self) -> Result<(), Invalid> {
        if let Some(one) = &self.house_card_id {
            length("houseCardId", one, 1, 32)?;
            pattern("houseCardId", one, "^[a-z0-9]+$")?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ViewChoice {
    #[serde(rename = "viewIds")]
    pub view_ids: Vec<Uuid>,
}

limited!(ViewChoice);
impl Limits for ViewChoice {
    fn check(&self) -> Result<(), Invalid> {
        count("viewIds", &self.view_ids, 0, 8)?;
        unique("viewIds", &self.view_ids)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct ViewEdit {
    pub cards: Vec<ViewCard>,
    #[serde(rename = "expectedVersion")]
    pub expected_version: i64,
    pub name: String,
}

limited!(ViewEdit);
impl Limits for ViewEdit {
    fn check(&self) -> Result<(), Invalid> {
        count("cards", &self.cards, 1, 24)?;
        whole("expectedVersion", &self.expected_version, 1, 2147483647)?;
        length("name", &self.name, 1, 80)?;
        pattern("name", &self.name, "\\S")?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct ViewList {
    pub views: Vec<View>,
}

limited!(ViewList);
impl Limits for ViewList {
    fn check(&self) -> Result<(), Invalid> {
        count("views", &self.views, 0, 40)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WaitingTv {
    #[serde(deserialize_with = "or_null")]
    pub room: Option<String>,
    #[serde(rename = "tvId")]
    pub tv_id: Uuid,
    #[serde(rename = "tvName")]
    pub tv_name: String,
}

/// A view as the display that shows it gets it, without the cards it may not see
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self")]
pub struct WallPage {
    pub cards: Vec<ViewCard>,
    pub id: Uuid,
    /// True only for the display owner's own view. Absent for family views.
    #[serde(
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub mine: Option<bool>,
    pub name: String,
}

limited!(WallPage);
impl Limits for WallPage {
    fn check(&self) -> Result<(), Invalid> {
        count("cards", &self.cards, 0, 24)?;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WatchTv {
    #[serde(rename = "tvId")]
    pub tv_id: Uuid,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Watching {
    #[serde(rename = "endsAt")]
    pub ends_at: Timestamp,
    #[serde(rename = "endsWithHours")]
    pub ends_with_hours: bool,
    #[serde(rename = "secondsRemaining")]
    pub seconds_remaining: i64,
    #[serde(rename = "tvId")]
    pub tv_id: Uuid,
    #[serde(rename = "tvName")]
    pub tv_name: String,
}

/// Blocked websites: game portals always; games while the child has no iPad time running. Lowercase names; each covers its subdomains.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WebFilter {
    #[serde(rename = "gamePortals")]
    pub game_portals: Vec<String>,
    pub games: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", deny_unknown_fields)]
pub struct WebFilterEdit {
    #[serde(rename = "gamePortals")]
    pub game_portals: Vec<String>,
    pub games: Vec<String>,
}

limited!(WebFilterEdit);
impl Limits for WebFilterEdit {
    fn check(&self) -> Result<(), Invalid> {
        count("gamePortals", &self.game_portals, 0, 500)?;
        for one in &self.game_portals {
            length("gamePortals", one, 0, 300)?;
        }
        count("games", &self.games, 0, 500)?;
        for one in &self.games {
            length("games", one, 0, 300)?;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Weekday {
    #[serde(rename = "sun")]
    Sun,
    #[serde(rename = "mon")]
    Mon,
    #[serde(rename = "tue")]
    Tue,
    #[serde(rename = "wed")]
    Wed,
    #[serde(rename = "thu")]
    Thu,
    #[serde(rename = "fri")]
    Fri,
    #[serde(rename = "sat")]
    Sat,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Window {
    /// Its effective end, if a parent ended it early; the planned end while it is `ending`
    #[serde(rename = "endsAt")]
    pub ends_at: Timestamp,
    pub id: Uuid,
    #[serde(rename = "startsAt")]
    pub starts_at: Timestamp,
}

/// Open until closesAt, or closed until opensAt
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WindowStatus {
    #[serde(
        rename = "closesAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub closes_at: Option<Timestamp>,
    pub open: bool,
    #[serde(
        rename = "opensAt",
        default,
        deserialize_with = "there",
        skip_serializing_if = "Option::is_none"
    )]
    pub opens_at: Option<Timestamp>,
}
