//! Everything a family has here, in one file that a parent can keep and read without us.
//!
//! Every column is written here as `table.column`. `test/export.test.mjs` goes through all of them and asks
//! about each that isn't: it goes into a list below, or into the test, with the reason why it stays out.
use super::{credentials::Caller, people, work::Look};
use crate::{
    answer::{Answer, text},
    fault::Fault,
};
use serde_json::json;

const ABOUT: &str = concat!(
    "Everything that ",
    env!("APP_NAME"),
    " has about your family. Times are in UTC. Days are your \
    household's own, and after 30 days they are all that is kept of a time. Something with `archived` or \
    `removed` was taken off your lists, at that time if it says one. Views that another parent has only for \
     themselves aren't in here."
);

/// A list in the file: its name, and a SELECT that gives each of its rows. The patch leaves out what is
/// empty.
type List = (&'static str, &'static str);

/// What belongs to the whole family, and the own views of the parent who asks, whose ID is `me`. Another
/// parent's own ones aren't in it. The words are the contract's, where it has them.
const FAMILY: &[List] = &[
    (
        "parents",
        "SELECT json_patch('{}', json_object('name', adult.name, 'email', adult.email,
            'since', strftime('%FT%TZ', adult.created, 'unixepoch'),
            'removed', strftime('%FT%TZ', adult.removed, 'unixepoch'),
            'mutedUntil', strftime('%FT%TZ', push_mute.until, 'unixepoch'))) AS json
         FROM adult LEFT JOIN push_mute ON push_mute.adult = adult.id
         ORDER BY adult.created, adult.rowid",
    ),
    (
        "devicesAndSessions",
        "SELECT json_patch('{}', json_object('kind', credential.kind, 'name', nullif(credential.name, ''),
            'parent', adult.name, 'madeBy', maker.name, 'platform', device.platform, 'onlyFor', owner.name,
            'shows', json(nullif((SELECT json_group_array(name) FROM (SELECT view.name FROM wall_page JOIN view ON view.id = wall_page.view
                WHERE wall_page.wall = credential.id AND (view.owner IS NULL OR view.owner = ?1->>'me')
                ORDER BY wall_page.place)), '[]')), 'mayUse', json(nullif(credential.scopes, '[]')),
            'children', json(iif(credential.children IS NULL, 'null', (SELECT json_group_array(child.name) FROM child
                WHERE child.id IN (SELECT value FROM json_each(credential.children))))),
            'since', strftime('%FT%TZ', credential.created, 'unixepoch'),
            'signedIn', strftime('%FT%TZ', credential.signed_in, 'unixepoch'),
            'lastUsed', strftime('%FT%TZ', credential.used, 'unixepoch'),
            'until', strftime('%FT%TZ', credential.until, 'unixepoch'))) AS json
         FROM credential LEFT JOIN adult ON adult.id = credential.adult
            LEFT JOIN adult AS maker ON maker.id = credential.maker LEFT JOIN device ON device.id = credential.id
            LEFT JOIN adult AS owner ON owner.id = credential.owner
         ORDER BY credential.created, credential.rowid",
    ),
    (
        "rewards",
        "SELECT json_patch('{}', json_object('title', reward.title, 'cost', reward.cost, 'target', reward.target,
            'minutes', reward.minutes, 'available', json(iif(reward.available, 'true', 'false')),
            'added', strftime('%FT%TZ', reward.created, 'unixepoch'),
            'archived', strftime('%FT%TZ', reward.archived, 'unixepoch'))) AS json
         FROM reward ORDER BY reward.created, reward.rowid",
    ),
    (
        "views",
        "SELECT json_patch('{}', json_object('name', view.name, 'onlyForYou', json(iif(view.owner IS NULL, 'null', 'true')),
            'cards', json((SELECT json_group_array(json_patch('{}', json_object('kind', value->>'kind', 'size', value->>'size',
                'child', (SELECT child.name FROM child WHERE child.id = value->>'childId')))) FROM json_each(view.cards))))) AS json
         FROM view WHERE view.owner IS NULL OR view.owner = ?1->>'me' ORDER BY view.name, view.id",
    ),
    (
        "homeTiles",
        "SELECT json_patch('{}', json_object('key', tile.key, 'label', tile.label, 'kind', tile.kind, 'value', tile.value,
            'at', strftime('%FT%TZ', tile.at, 'unixepoch'))) AS json
         FROM tile ORDER BY tile.rowid",
    ),
    (
        "tvs",
        "SELECT json_patch('{}', json_object('name', tv.name, 'room', tv.room, 'openHours', json(tv.open_hours),
            'added', strftime('%FT%TZ', tv.created, 'unixepoch'),
            'removed', strftime('%FT%TZ', tv.removed, 'unixepoch'))) AS json
         FROM tv ORDER BY tv.created, tv.rowid",
    ),
    (
        "tvsOpenedByParents",
        "SELECT json_patch('{}', json_object('at', strftime('%FT%TZ', tv_opening.at, 'unixepoch'), 'action', tv_opening.action,
            'tvName', tv.name, 'until', strftime('%FT%TZ', tv_opening.until, 'unixepoch'), 'by', adult.name,
            'viaAssistant', json(iif(tv_opening.assistant, 'true', 'false')))) AS json
         FROM tv_opening JOIN tv ON tv.id = tv_opening.tv LEFT JOIN adult ON adult.id = tv_opening.adult
         ORDER BY tv_opening.at, tv_opening.rowid",
    ),
    (
        "tvWatchedByParents",
        "SELECT json_patch('{}', json_object('tvName', tv.name, 'startedAt', strftime('%FT%TZ', tv_session.started, 'unixepoch'),
            'endedAt', strftime('%FT%TZ', tv_session.ended, 'unixepoch'), 'endReason', tv_session.why)) AS json
         FROM tv_session JOIN tv ON tv.id = tv_session.tv
         WHERE tv_session.child IS NULL ORDER BY tv_session.started, tv_session.rowid",
    ),
    (
        "recipes",
        "SELECT json_patch('{}', json_object('title', recipe.title, 'servings', recipe.servings,
            'ingredients', json(recipe.ingredients), 'steps', json(recipe.steps),
            'archived', json(iif(recipe.archived, 'true', 'null')))) AS json
         FROM recipe ORDER BY recipe.title COLLATE NOCASE, recipe.rowid",
    ),
    (
        "meals",
        "SELECT json_patch('{}', json_object('date', meal.date, 'slot', meal.slot, 'title', coalesce(recipe.title, meal.title),
            'fromRecipe', json(iif(meal.recipe IS NULL, 'null', 'true')), 'note', meal.note)) AS json
         FROM meal LEFT JOIN recipe ON recipe.id = meal.recipe
         ORDER BY meal.date, CASE meal.slot WHEN 'breakfast' THEN 1 WHEN 'lunch' THEN 2 ELSE 3 END",
    ),
    (
        "awardRules",
        "SELECT json_patch('{}', json_object('activityKey', award_rule.activity, 'points', award_rule.points,
            'dailyLimit', award_rule.daily_limit, 'archived', json(iif(award_rule.archived, 'true', 'null')))) AS json
         FROM award_rule ORDER BY award_rule.activity, award_rule.rowid",
    ),
    (
        "blockedWebsites",
        "SELECT json_object('name', blocked_site.name, 'list', iif(blocked_site.portal, 'gamePortals', 'games')) AS json
         FROM blocked_site ORDER BY blocked_site.portal, blocked_site.name",
    ),
    (
        "googleAccounts",
        "SELECT json_patch('{}', json_object('email', google_account.email, 'connectedBy', adult.name,
            'connected', strftime('%FT%TZ', google_account.created, 'unixepoch'),
            'needsSignIn', json(iif(google_account.refused, 'true', 'null')),
            'calendars', json((SELECT json_group_array(calendar.name) FROM google_calendar
                JOIN calendar ON calendar.id = google_calendar.calendar
                WHERE google_calendar.account = google_account.id)))) AS json
         FROM google_account JOIN adult ON adult.id = google_account.adult ORDER BY google_account.email",
    ),
    (
        "calendars",
        "SELECT json_patch('{}', json_object('name', calendar.name, 'color', calendar.color,
            'comesFrom', iif(calendar.provider = 'ics', 'a link', calendar.provider), 'key', calendar.house_key,
            'shownOnTheWall', json(iif(calendar.shown, 'true', 'false')),
            'added', strftime('%FT%TZ', calendar.created, 'unixepoch'), 'madeBy', maker.name,
            'lastUpdate', strftime('%FT%TZ', calendar.synced, 'unixepoch'), 'problem', calendar.error)) AS json
         FROM calendar LEFT JOIN adult AS maker ON maker.id = calendar.maker
         ORDER BY calendar.name, calendar.rowid",
    ),
    (
        "calendarEvents",
        "SELECT json_patch('{}', json_object('calendar', calendar.name, 'title', calendar_event.title,
            'starts', strftime('%FT%TZ', calendar_event.starts, 'unixepoch'),
            'ends', strftime('%FT%TZ', calendar_event.ends, 'unixepoch'),
            'firstDay', calendar_event.first_day, 'dayAfter', calendar_event.end_day,
            'maybe', json(iif(calendar_event.tentative, 'true', 'null')),
            'repeats', json(iif(calendar_event.repeats, 'true', 'null')),
            'for', json((SELECT json_group_array(child.name) FROM child WHERE child.id IN (SELECT value FROM json_each(
                (SELECT calendar_choice.children FROM calendar_choice
                    WHERE calendar_choice.event IN (calendar_event.id, calendar_event.series)
                    ORDER BY calendar_choice.event = calendar_event.series LIMIT 1))))))) AS json
         FROM calendar_event JOIN calendar ON calendar.id = calendar_event.calendar
         ORDER BY coalesce(calendar_event.first_day, date(calendar_event.starts, 'unixepoch')), calendar_event.starts",
    ),
];

/// What belongs to one child, whose ID is `child`.
const CHILD: &[List] = &[
    (
        "choresAndRoutines",
        "SELECT json_patch('{}', json_object('kind', task.kind, 'title', task.title, 'points', task.points,
            'days', json(iif(task.days = 0, 'null', (SELECT json_group_array(value) FROM json_each(
                '[\"Sunday\", \"Monday\", \"Tuesday\", \"Wednesday\", \"Thursday\", \"Friday\", \"Saturday\"]') WHERE task.days >> key & 1))),
            'date', task.date, 'firstDay', task.since,
            'steps', json(iif(task.kind = 'chore', 'null', (SELECT json_group_array(value->>'title') FROM json_each(task.steps)))),
            'added', strftime('%FT%TZ', task.created, 'unixepoch'),
            'archived', strftime('%FT%TZ', task.archived, 'unixepoch'))) AS json
         FROM task WHERE task.child = ?1->>'child' ORDER BY task.created, task.rowid",
    ),
    (
        "whatWasDone",
        "SELECT json_patch('{}', json_object('day', occurrence.day, 'title', task.title, 'points', occurrence.points,
            'state', occurrence.state, 'sentBackBecause', occurrence.reason,
            'steps', json(iif(occurrence.ticked = '[]', 'null', (SELECT json_group_array(value->>'title') FROM json_each(task.steps)
                WHERE value->>'id' IN (SELECT value FROM json_each(occurrence.ticked))))),
            'finished', json(nullif((SELECT json_group_array(json_object('at', strftime('%FT%TZ', finish.at, 'unixepoch'),
                'title', finish.title, 'points', finish.points,
                'answer', CASE finish.approved WHEN 1 THEN 'approved' WHEN 0 THEN 'sent back' ELSE 'waiting' END,
                'answered', strftime('%FT%TZ', finish.decided, 'unixepoch'), 'by', adult.name))
                FROM finish LEFT JOIN adult ON adult.id = finish.adult
                WHERE finish.occurrence = occurrence.id), '[]')))) AS json
         FROM occurrence JOIN task ON task.id = occurrence.task
         WHERE occurrence.child = ?1->>'child' ORDER BY occurrence.day, occurrence.rowid",
    ),
    (
        "pointsHistory",
        "SELECT json_patch('{}', json_object('at', strftime(iif(entry.day_only, '%F', '%FT%TZ'), entry.at, 'unixepoch'),
            'kind', CASE entry.kind WHEN 'award' THEN 'earned' WHEN 'reversal' THEN 'reversed'
                WHEN 'spend' THEN 'redeemed' WHEN 'refund' THEN 'refunded' ELSE 'corrected' END,
            'points', entry.points, 'title', nullif(entry.title, ''), 'reason', entry.reason, 'by', adult.name)) AS json
         FROM entry LEFT JOIN adult ON adult.id = entry.adult
         WHERE entry.child = ?1->>'child' ORDER BY entry.number",
    ),
    (
        "rewardsAskedFor",
        "SELECT json_patch('{}', json_object('title', nullif(redemption.title, ''), 'cost', redemption.cost,
            'target', redemption.target, 'minutes', redemption.minutes, 'status', redemption.status,
            'requestedAt', strftime(iif(redemption.day_only, '%F', '%FT%TZ'), redemption.at, 'unixepoch'),
            'fulfilledAt', strftime(iif(redemption.day_only, '%F', '%FT%TZ'), redemption.fulfilled, 'unixepoch'),
            'cancelledAt', strftime(iif(redemption.day_only, '%F', '%FT%TZ'), redemption.cancelled, 'unixepoch'))) AS json
         FROM redemption WHERE redemption.child = ?1->>'child' ORDER BY redemption.at, redemption.rowid",
    ),
    (
        "bankedTime",
        "SELECT json_patch('{}', json_object('at', strftime(iif(credit.day_only, '%F', '%FT%TZ'), credit.created, 'unixepoch'), 'target', credit.screen,
            'boughtWith', nullif(redemption.title, ''), 'by', adult.name, 'seconds', credit.seconds, 'secondsUsed', credit.used,
            'secondsLeft', iif(credit.closed, 0, credit.seconds - credit.used))) AS json
         FROM credit LEFT JOIN adult ON adult.id = credit.adult LEFT JOIN redemption ON redemption.id = credit.redemption
         WHERE credit.child = ?1->>'child' ORDER BY credit.created, credit.rowid",
    ),
    (
        "ipadTime",
        "SELECT json_patch('{}', json_object('startsAt', strftime('%FT%TZ', unlock.starts, 'unixepoch'),
            'endsAt', strftime('%FT%TZ', unlock.ends, 'unixepoch'))) AS json
         FROM unlock WHERE unlock.child = ?1->>'child' ORDER BY unlock.starts, unlock.rowid",
    ),
    (
        "timeRequests",
        "SELECT json_patch('{}', json_object('askedAt', strftime('%FT%TZ', time_request.asked, 'unixepoch'),
            'state', CASE WHEN time_request.choice IS NULL THEN 'pending' WHEN time_request.choice = 'no' THEN 'declined' ELSE 'approved' END,
            'choice', time_request.choice, 'decidedAt', strftime('%FT%TZ', time_request.answered, 'unixepoch'),
            'grantedUntil', strftime('%FT%TZ', time_request.until, 'unixepoch'), 'by', adult.name)) AS json
         FROM time_request LEFT JOIN adult ON adult.id = time_request.adult
         WHERE time_request.child = ?1->>'child' ORDER BY time_request.asked, time_request.rowid",
    ),
    (
        "onTheLockedDevice",
        "SELECT json_patch('{}', json_object('at', strftime('%FT%TZ', lock_event.at, 'unixepoch'), 'kind', lock_event.kind,
            'device', lock_event.device)) AS json
         FROM lock_event WHERE lock_event.child = ?1->>'child' ORDER BY lock_event.at, lock_event.rowid",
    ),
    (
        "tvTime",
        "SELECT json_patch('{}', json_object('tvName', tv.name, 'startedAt', strftime('%FT%TZ', tv_session.started, 'unixepoch'),
            'endedAt', strftime('%FT%TZ', tv_session.ended, 'unixepoch'), 'endReason', tv_session.why,
            'secondsUsed', tv_session.charged)) AS json
         FROM tv_session JOIN tv ON tv.id = tv_session.tv
         WHERE tv_session.child = ?1->>'child' ORDER BY tv_session.started, tv_session.rowid",
    ),
    (
        "olderTimeByDay",
        "SELECT json_object('day', screen_day.day, 'target', screen_day.screen, 'minutes', (screen_day.seconds + 59) / 60) AS json
         FROM screen_day WHERE screen_day.child = ?1->>'child' ORDER BY screen_day.day, screen_day.screen",
    ),
    (
        "learningAccounts",
        "SELECT json_patch('{}', json_object('provider', learning_link.provider, 'externalId', learning_link.account,
            'linkedAt', strftime('%FT%TZ', learning_link.at, 'unixepoch'))) AS json
         FROM learning_link WHERE learning_link.child = ?1->>'child' ORDER BY learning_link.at, learning_link.rowid",
    ),
    (
        "learningAwards",
        "SELECT json_patch('{}', json_object('day', learning_award.day, 'activityKey', nullif(learning_award.activity, ''),
            'points', learning_award.points, 'provider', learning_award.provider, 'externalId', nullif(learning_award.account, ''))) AS json
         FROM learning_award WHERE learning_award.child = ?1->>'child' ORDER BY learning_award.day, learning_award.rowid",
    ),
];

/// One row per line, so that it can be read in any editor.
pub fn everything(look: &Look, caller: &Caller) -> Result<Answer, Fault> {
    let mut file = String::from("{\n");
    let about = json!({"about": ABOUT, "madeAt": look.time()?});
    file += &inside(&about.to_string());
    file += ",\n\"household\": ";
    file += &look
        .texts(
            "SELECT json_patch('{}', json_object('name', household.name, 'timeZone', household.zone,
                'firstDay', household.first_day, 'lockMessage', lock_message.words)) AS json
             FROM household LEFT JOIN lock_message",
            json!({}),
        )?
        .concat();
    lists(&mut file, look, FAMILY, &json!({"me": caller.adult}))?;
    file += ",\n\"children\": [";
    for (number, child) in people::children(look, None)?.iter().enumerate() {
        let values = json!({"child": child.id});
        let about = look.texts(
            "SELECT json_patch('{}', json_object('name', child.name, 'color', child.color, 'points', coalesce(balance.points, 0),
                'since', strftime('%FT%TZ', child.created, 'unixepoch'),
                'archived', strftime('%FT%TZ', child.archived, 'unixepoch'),
                'allowedHours', json(iif(hours.child IS NULL, 'null', json_object(
                    'schoolNights', json_array(hours.school_from, hours.school_to),
                    'weekends', json_array(hours.weekend_from, hours.weekend_to)))))) AS json
             FROM child LEFT JOIN balance ON balance.child = child.id LEFT JOIN hours ON hours.child = child.id
             WHERE child.id = ?1->>'child'",
            values.clone(),
        )?;
        file += if number == 0 { "\n{" } else { ",\n{" };
        file += &inside(&about.concat());
        lists(&mut file, look, CHILD, &values)?;
        file.push('}');
    }
    file += "]\n}\n";
    Ok(text(file))
}

/// A JSON object without its braces, to go on with.
fn inside(object: &str) -> String {
    let inside = object
        .strip_prefix('{')
        .and_then(|rest| rest.strip_suffix('}'));
    inside.unwrap_or_default().to_owned()
}

fn lists(
    file: &mut String,
    look: &Look,
    lists: &[List],
    values: &serde_json::Value,
) -> Result<(), Fault> {
    for (name, select) in lists {
        let rows = look.texts(select, values.clone())?.join(",\n  ");
        *file += &format!(",\n\"{name}\": [\n  {rows}]");
    }
    Ok(())
}
