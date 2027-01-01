//! AI help: a parent asks about the family's day, and the service that a parent chose answers. `ai.rs` talks to
//! the service, and `help_family.rs` has all that it sees.
//!
//! Nothing is sent unless this server has it switched on, a parent has set it up, and every parent has said yes to
//! `TERMS`, to this service and to who pays. That is looked at again before each request and before the answer is stored.
//!
//! A question takes up to three requests, and waits for them here, not as a job: it is stored and counted first, so
//! it never costs twice, and nothing in this family waits for it. What was said is sealed, only the parent
//! who asked sees it, and it is deleted after `KEEP_S`.
use super::{
    Asked, Household, commands,
    credentials::Caller,
    help_family::{self as family, Room, Suggestion, Wants},
    jobs::Kind,
    live::Topic,
    wanted,
    work::{Change, Look, timestamp},
};
use crate::{
    ai::{self, Key, No, Service, Takes},
    answer::{Answer, nothing, ok},
    fault::{Fault, must, not_found, refuse, stale},
    settings::{self, Included},
};
use api::{
    access::Rule,
    requests::{HelpChange, HelpRead, Request as Wanted},
    types::{
        Help, HelpAnswer, HelpPart, HelpPays, HelpProblem as Problem, HelpQuestion,
        HelpQuestionList, HelpQuestionState as State, HelpService, HelpSetup, HelpSetupShown,
        HelpYours,
    },
};
use rules::{Moment, Now};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;
use worker::{Delay, Url};

/// What parents say yes to: the words on the page. Whoever sends more than they say, or keeps it longer, changes
/// the words, this number and the one beside the words (web/src/routes/help/terms.ts), and every parent is asked again.
const TERMS: i64 = 1;
/// How long a question and its answer stay.
pub const KEEP_S: i64 = 24 * 60 * 60;
/// For each parent.
const A_DAY: i64 = 30;
/// The most questions a month that a family can choose when this server pays. With a key of its own the contract's
/// limit counts.
const INCLUDED_A_MONTH: i64 = 200;
/// A question that is still being asked after this was cut off, by a new version of this server for example. Three
/// requests and the time between them are shorter.
const CUT_OFF_S: i64 = 240;
/// How much of the last questions goes along: how many, and their bytes.
const BEFORE: usize = 3;
const BEFORE_BYTES: usize = 4_000;
/// The longest answer that is kept, in characters. It is asked for a far shorter one.
const LONGEST: usize = 4_000;

const INSTRUCTIONS: &str = include_str!("help.txt");

/// What is sealed under which name.
const KEY: &str = "ai_key";
const QUESTION: &str = "ai_question";

pub const STEPS: &[&str] = &["
    CREATE TABLE help_setup (
        one INTEGER PRIMARY KEY CHECK (one = 1),
        pays TEXT NOT NULL CHECK (pays IN ('own', 'included')),
        service TEXT NOT NULL,
        address TEXT NOT NULL, -- where the questions go
        model TEXT NOT NULL,
        key TEXT, -- sealed, and it opens only for this service and address
        ending TEXT, -- all that is shown of it
        effort INTEGER NOT NULL CHECK (effort IN (0, 1)), -- what the model can be asked with
        shape INTEGER NOT NULL CHECK (shape IN (0, 1)),
        questions INTEGER NOT NULL, -- at most, in a month
        version INTEGER NOT NULL,
        CHECK ((pays = 'own') = (key IS NOT NULL))
    ) STRICT;

    -- The last version that a setup had. It goes on counting after one is removed, so a page that shows the one from
    -- before can't say yes to the next.
    CREATE TABLE help_version (
        one INTEGER PRIMARY KEY CHECK (one = 1),
        version INTEGER NOT NULL
    ) STRICT;

    -- Each parent's last answer. A yes counts for these terms, this service and this address. When any of that or who
    -- pays changes, `address` is emptied, and then it counts for nothing.
    CREATE TABLE help_answer (
        adult TEXT PRIMARY KEY REFERENCES adult (id),
        yes INTEGER NOT NULL CHECK (yes IN (0, 1)),
        terms INTEGER NOT NULL,
        service TEXT NOT NULL,
        address TEXT NOT NULL,
        at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE help_question (
        id TEXT PRIMARY KEY,
        adult TEXT NOT NULL REFERENCES adult (id),
        at INTEGER NOT NULL,
        service TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('asked', 'answered', 'failed')),
        problem TEXT,
        parts TEXT NOT NULL, -- those that were sent
        words TEXT NOT NULL -- sealed: the question, the answer and what was suggested
    ) STRICT;

    -- What was asked and what it used. They stay when the questions are deleted, or that would be a way around
    -- the limits.
    CREATE TABLE help_day (
        adult TEXT NOT NULL REFERENCES adult (id),
        day TEXT NOT NULL,
        questions INTEGER NOT NULL,
        PRIMARY KEY (adult, day)
    ) STRICT;
    CREATE TABLE help_month (
        month TEXT NOT NULL,
        service TEXT NOT NULL,
        model TEXT NOT NULL,
        questions INTEGER NOT NULL,
        input INTEGER NOT NULL, -- tokens
        output INTEGER NOT NULL,
        PRIMARY KEY (month, service, model)
    ) STRICT;
"];

/// Nobody but the parents gets here (`x-actors`). It needs the settings and opens what is sealed, so it is a change.
pub fn read(change: &Change, caller: &Caller, wanted: HelpRead) -> Result<Answer, Fault> {
    match wanted {
        HelpRead::GetHelp => ok(&help(change, caller)?),
        HelpRead::ListHelpQuestions => {
            switched_on(change)?;
            let rows = questions(change, must(caller.adult)?, None)?.into_iter();
            let questions = rows.map(|row| row.shown(change));
            ok(&HelpQuestionList {
                questions: questions.collect::<Result<_, _>>()?,
            })
        }
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: HelpChange) -> Result<Answer, Fault> {
    switched_on(change)?;
    let adult = must(caller.adult)?;
    match wanted {
        HelpChange::AnswerHelp { body } => {
            say(change, adult, &body)?;
            ok(&help(change, caller)?)
        }
        HelpChange::RemoveHelp => {
            remove(change)?;
            nothing()
        }
        HelpChange::ForgetHelpQuestions => {
            forget_questions_of(change, adult)?;
            nothing()
        }
        HelpChange::AddHelpSuggestion {
            question_id,
            suggestion_id,
        } => add(change, caller, question_id, suggestion_id),
        // These ask outside, in `answer`.
        HelpChange::AskHelp { .. } | HelpChange::SetUpHelp { .. } => must(None),
    }
}

/// For what has to ask outside.
pub async fn answer(household: &Household, asked: &Asked) -> Result<Answer, Fault> {
    let now = household.now()?;
    let (operation, parameters, caller) = household.admit(asked, &now)?;
    let rule = operation.rule();
    let wanted = wanted(asked, operation, &parameters)?;
    if let Some(answer) = commands::before(household, &now, &caller, asked, rule)? {
        return Ok(answer);
    }
    match wanted {
        Wanted::HelpChange(HelpChange::SetUpHelp { body }) => {
            set_up(household, asked, rule, &now, &body).await
        }
        Wanted::HelpChange(HelpChange::AskHelp { body }) => {
            let begin = |change: &Change| begin(change, &caller, body.text);
            let begun = commands::once(household, &now, &caller, asked, rule, begin)?;
            household.settle().await; // so that it is deleted in time, whatever happens now
            match begun.question {
                Some(question) => ask(household, asked, question).await,
                None => Ok(begun),
            }
        }
        _ => must(None),
    }
}

fn switched_on(change: &Change) -> Result<(), Fault> {
    if settings::ai_help(change.env) {
        return Ok(());
    }
    refuse(422, "not_available", "This server has no AI help.")
}

/// Who answers, and who pays.
#[derive(Clone, Deserialize)]
struct Setup {
    pays: HelpPays,
    service: HelpService,
    address: String,
    model: String,
    key: Option<String>,
    ending: Option<String>,
    effort: bool,
    shape: bool,
    questions: i64,
    version: i64,
}

impl Setup {
    fn find(look: &Look) -> Result<Option<Self>, Fault> {
        look.one(
            "SELECT json_object('pays', pays, 'service', service, 'address', address, 'model', model, 'key', key,
                 'ending', ending, 'effort', json(iif(effort, 'true', 'false')),
                 'shape', json(iif(shape, 'true', 'false')), 'questions', questions, 'version', version) AS json
             FROM help_setup",
            json!({}),
        )
    }

    /// Whether it can be asked at all. A server that paid may have stopped.
    fn works(&self, change: &Change) -> bool {
        self.pays == HelpPays::Own || Included::from(change.env).is_some()
    }

    /// Whoever said yes to it has said yes to this too.
    fn is_same(&self, service: &Service, pays: HelpPays) -> bool {
        let place = (self.service, self.address.as_str());
        place == (service.kind, service.address.as_str()) && self.pays == pays
    }

    /// For `compatible` alone: the others have one place each.
    fn host(&self) -> Option<String> {
        let address = Url::parse(&self.address).ok()?;
        let host = address.host_str()?.to_owned();
        (self.service == HelpService::Compatible).then_some(host)
    }

    const fn takes(&self) -> Takes {
        Takes {
            effort: self.effort,
            shape: self.shape,
        }
    }

    fn open_key(&self, change: &Change) -> Result<Key, Fault> {
        let sealed = must(self.key.as_deref())?;
        let place = place(self.service, &self.address);
        Ok(Key::new(change.seal(KEY)?.open_text(&place, sealed)?))
    }

    /// Whom to ask, and with which key.
    fn open(&self, change: &Change) -> Result<(Service, Key), Fault> {
        let (model, takes, key) = match self.pays {
            HelpPays::Own => (self.model.clone(), self.takes(), self.open_key(change)?),
            HelpPays::Included => {
                let Included { model, key } = must(Included::from(change.env))?;
                let same = model == self.model; // of another one we don't know what it takes
                let takes = if same { self.takes() } else { Takes::default() };
                (model, takes, key)
            }
        };
        let service = Service {
            kind: self.service,
            address: must(Url::parse(&self.address).ok())?,
            model,
            takes,
        };
        Ok((service, key))
    }
}

/// Where a key is sealed: it opens for no other service, and at no other address.
fn place(service: HelpService, address: &str) -> String {
    json!([service, address]).to_string()
}

/// A parent's name, and their answer.
#[derive(Deserialize)]
struct Parent {
    id: Uuid,
    name: String,
    yes: Option<bool>,
    /// It is an answer to what counts now.
    counts: bool,
}

/// Every parent, also one who came today.
fn parents(look: &Look, setup: Option<&Setup>) -> Result<Vec<Parent>, Fault> {
    look.rows(
        "SELECT json_object('id', adult.id, 'name', adult.name,
             'yes', json(CASE yes WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),
             'counts', json(iif(terms = ?1->>'terms' AND service = ?1->>'service' AND address = ?1->>'address',
                 'true', 'false'))) AS json
         FROM adult LEFT JOIN help_answer ON help_answer.adult = adult.id
         WHERE removed IS NULL ORDER BY adult.created, adult.rowid",
        json!({
            "terms": TERMS,
            "service": setup.map(|setup| setup.service),
            "address": setup.map(|setup| &setup.address),
        }),
    )
}

impl Parent {
    const fn says_yes(&self) -> bool {
        self.counts && matches!(self.yes, Some(true))
    }
}

/// The setup, if a question may be sent now.
fn ready(change: &Change) -> Result<Setup, Fault> {
    switched_on(change)?;
    let setup = Setup::find(change)?.filter(|setup| setup.works(change));
    let Some(setup) = setup else {
        return not_set_up();
    };
    if !parents(change, Some(&setup))?.iter().all(Parent::says_yes) {
        let words = "AI help is off until every parent has said yes.";
        return refuse(422, "not_on", words);
    }
    Ok(setup)
}

fn not_set_up<T>() -> Result<T, Fault> {
    refuse(422, "not_set_up", "Set up AI help first.")
}

fn help(change: &Change, caller: &Caller) -> Result<Help, Fault> {
    let mut help = Help {
        available: settings::ai_help(change.env),
        cents_this_month: None,
        included: false,
        on: false,
        setup: None,
        terms: TERMS,
        used_this_month: 0,
        waits_for: Vec::new(),
        yours: None,
    };
    if !help.available {
        return Ok(help);
    }
    let setup = Setup::find(change)?;
    let included = Included::from(change.env);
    let parents = parents(change, setup.as_ref())?;
    let mine = parents.iter().find(|one| Some(one.id) == caller.adult);
    help.yours = mine.and_then(|mine| {
        Some(match mine.yes? {
            false => HelpYours::No,
            true if mine.counts => HelpYours::Yes,
            true => HelpYours::Old,
        })
    });
    let missing = parents.iter().filter(|one| !one.says_yes());
    help.waits_for = missing.map(|one| one.name.clone()).collect();
    help.on = setup.as_ref().is_some_and(|setup| setup.works(change)) && help.waits_for.is_empty();
    let model = setup.as_ref().map(|setup| match (&included, setup.pays) {
        (Some(included), HelpPays::Included) => included.model.clone(),
        _ => setup.model.clone(),
    });
    let used = used(change)?;
    help.used_this_month = used.iter().map(|used| used.questions).sum();
    let next = setup.as_ref().zip(model.as_deref());
    help.cents_this_month = cents(&used, next.map(|(setup, model)| (setup.service, model)));
    help.setup = setup.zip(model).map(|(setup, model)| HelpSetupShown {
        host: setup.host(),
        key_ending: setup.ending.clone(),
        model,
        pays: setup.pays,
        questions_a_month: setup.questions,
        service: setup.service,
        version: setup.version,
    });
    help.included = included.is_some();
    Ok(help)
}

/// What went to one model this month.
#[derive(Deserialize)]
struct Used {
    service: HelpService,
    model: String,
    questions: i64,
    tokens: (i64, i64),
}

/// By the family's own calendar.
fn used(look: &Look) -> Result<Vec<Used>, Fault> {
    look.rows(
        "SELECT json_object('service', service, 'model', model, 'questions', questions,
             'tokens', json_array(input, output)) AS json
         FROM help_month WHERE month = ?1->>'month'",
        json!({"month": month(look.now)}),
    )
}

fn month(now: &Now) -> String {
    now.today().strftime("%Y-%m").to_string()
}

/// `next` is who is asked the next time.
fn cents(used: &[Used], next: Option<(HelpService, &str)>) -> Option<i64> {
    if let Some((service, model)) = next {
        ai::price(service, model, (0, 0))?;
    }
    let mut all = 0;
    for one in used.iter().filter(|one| one.tokens != (0, 0)) {
        all += ai::price(one.service, &one.model, one.tokens)?;
    }
    Some((all + 999_999) / 1_000_000)
}

/// A parent's own yes or no.
fn say(change: &Change, adult: Uuid, body: &HelpAnswer) -> Result<(), Fault> {
    let Some(setup) = Setup::find(change)? else {
        return not_set_up();
    };
    let seen =
        body.terms == TERMS && body.service == setup.service && body.version == setup.version;
    // A no is a no, whatever the page showed.
    if body.yes && !seen {
        let words = "This changed meanwhile. Reload the page and read it again.";
        return refuse(409, "other_terms", words);
    }
    change.run(
        "INSERT INTO help_answer (adult, yes, terms, service, address, at)
         VALUES (?1->>'adult', iif(?1->>'yes', 1, 0), ?1->>'terms', ?1->>'service', ?1->>'address', ?1->>'now')
         ON CONFLICT DO UPDATE SET yes = excluded.yes, terms = excluded.terms, service = excluded.service,
             address = excluded.address, at = excluded.at",
        json!({
            "adult": adult, "yes": body.yes, "terms": TERMS, "service": setup.service, "address": setup.address,
            "now": change.now.at.0,
        }),
    )?;
    if !body.yes {
        forget_questions_of(change, adult)?;
    }
    change.tell(Topic::Credentials, None); // only parents hear it
    Ok(())
}

/// What a parent wants to set up, once it has been checked here.
struct Plan {
    before: Option<Setup>,
    service: Service,
    key: Key,
    /// The service has been asked about all of this before.
    known: bool,
}

fn plan(change: &Change, wanted: &HelpSetup) -> Result<Plan, Fault> {
    switched_on(change)?;
    let before = Setup::find(change)?;
    if before.as_ref().map_or(0, |setup| setup.version) != wanted.expected_version {
        return Err(stale("setup"));
    }
    let own = wanted.pays == HelpPays::Own;
    if (wanted.service == HelpService::Compatible) != wanted.address.is_some() {
        let words = "address: only for a compatible service, and there it is needed";
        return refuse(400, "invalid_request", words);
    }
    if !own && wanted.key.is_some() {
        return refuse(400, "invalid_request", "key: only with a key of your own");
    }
    let included = Included::from(change.env).filter(|_| wanted.service == HelpService::Anthropic);
    if !own && included.is_none() {
        let words = "This server doesn't pay for this service.";
        return refuse(422, "not_included", words);
    }
    if !own && wanted.questions_a_month > INCLUDED_A_MONTH {
        let words = format!("questionsAMonth: at most {INCLUDED_A_MONTH} when this server pays");
        return refuse(400, "invalid_request", words);
    }
    if wanted.service == HelpService::Openai && wanted.zero_retention != Some(true) {
        let words = "OpenAI has to approve zero data retention for this account first.";
        return refuse(422, "zero_retention_needed", words);
    }
    let Some(address) = ai::address(wanted.service, wanted.address.as_deref()) else {
        return unreachable();
    };
    let mut service = Service {
        kind: wanted.service,
        address,
        model: wanted.model.clone(),
        takes: Takes::default(),
    };
    let same = before
        .as_ref()
        .filter(|before| before.is_same(&service, wanted.pays));
    let key = match (included.filter(|_| !own), &wanted.key, same) {
        (Some(included), ..) => {
            service.model = included.model;
            included.key
        }
        (None, Some(key), _) => Key::new(key.clone()),
        (None, None, Some(before)) => before.open_key(change)?,
        (None, None, None) => {
            let words = "Enter the key for this service.";
            return refuse(422, "key_needed", words);
        }
    };
    let same = same.filter(|before| before.model == service.model && wanted.key.is_none());
    if let Some(before) = same {
        service.takes = before.takes();
    }
    Ok(Plan {
        known: same.is_some(),
        service,
        key,
        before,
    })
}

fn unreachable<T>() -> Result<T, Fault> {
    let words = "This service can't be reached. Check the address, or try again later.";
    refuse(422, "service_unreachable", words)
}

async fn set_up(
    household: &Household,
    asked: &Asked,
    rule: &Rule,
    now: &Now,
    body: &HelpSetup,
) -> Result<Answer, Fault> {
    let first = household.change(now, |change| plan(change, body))?;
    let takes = match first.known {
        true => first.service.takes,
        false => match first.service.check(&first.key).await? {
            Ok(takes) => takes,
            Err(No::Key) => {
                let words = "The service doesn't take this key.";
                return refuse(422, "bad_key", words);
            }
            Err(No::Model) => {
                let words = "The service doesn't have this model.";
                return refuse(422, "no_such_model", words);
            }
            Err(No::Unreachable) => return unreachable(),
        },
    };
    // Other calls ran meanwhile, and whoever asked can be out by now.
    let now = household.now()?;
    let (.., caller) = household.admit(asked, &now)?;
    commands::once(household, &now, &caller, asked, rule, |change| {
        let plan = plan(change, body)?;
        keep(change, &plan, body, takes)?;
        ok(&help(change, &caller)?)
    })
}

fn keep(change: &Change, plan: &Plan, body: &HelpSetup, takes: Takes) -> Result<(), Fault> {
    let Plan { service, key, .. } = plan;
    let own = body.pays == HelpPays::Own;
    let sealed = match own {
        true => {
            let place = place(service.kind, service.address.as_str());
            Some(change.seal(KEY)?.close_text(&place, key.open())?)
        }
        false => None,
    };
    let version: Option<i64> = change
        .returning(
            "INSERT INTO help_version (one, version) VALUES (1, 1)
             ON CONFLICT DO UPDATE SET version = version + 1 RETURNING CAST(version AS TEXT) AS json",
            json!({}),
        )?
        .pop();
    change.run(
        "INSERT INTO help_setup (one, pays, service, address, model, key, ending, effort, shape, questions, version)
         VALUES (1, ?1->>'pays', ?1->>'service', ?1->>'address', ?1->>'model', ?1->>'key', ?1->>'ending',
             iif(?1->>'effort', 1, 0), iif(?1->>'shape', 1, 0), ?1->>'questions', ?1->>'version')
         ON CONFLICT DO UPDATE SET pays = excluded.pays, service = excluded.service, address = excluded.address,
             model = excluded.model, key = excluded.key, ending = excluded.ending, effort = excluded.effort,
             shape = excluded.shape, questions = excluded.questions, version = excluded.version",
        json!({
            "pays": body.pays, "service": service.kind, "address": service.address.as_str(), "model": service.model,
            "key": sealed, "ending": own.then(|| key.ending()), "effort": takes.effort, "shape": takes.shape,
            "questions": body.questions_a_month, "version": must(version)?,
        }),
    )?;
    let before = plan.before.as_ref();
    if before.is_some_and(|before| !before.is_same(service, body.pays)) {
        // Also after a change back: everybody is asked again.
        change.run("UPDATE help_answer SET address = ''", json!({}))?;
        change.run("DELETE FROM help_question", json!({}))?;
    }
    change.tell(Topic::Credentials, None);
    Ok(())
}

/// The key, every answer and every question. What was used stays counted.
pub fn remove(change: &Change) -> Result<(), Fault> {
    change.run("DELETE FROM help_setup", json!({}))?;
    change.run("DELETE FROM help_answer", json!({}))?;
    change.run("DELETE FROM help_question", json!({}))?;
    change.tell(Topic::Credentials, None);
    Ok(())
}

/// For a parent who is removed, or who signs in with another address from now on: then they haven't answered yet.
pub fn forget_parent(change: &Change, adult: Uuid) -> Result<(), Fault> {
    let adult = json!({"adult": adult});
    for sql in [
        "DELETE FROM help_question WHERE adult = ?1->>'adult'",
        "DELETE FROM help_answer WHERE adult = ?1->>'adult'",
    ] {
        change.run(sql, adult.clone())?;
    }
    change.tell(Topic::Credentials, None); // it is off now, or it waited only for them
    Ok(())
}

fn forget_questions_of(change: &Change, adult: Uuid) -> Result<(), Fault> {
    change.run(
        "DELETE FROM help_question WHERE adult = ?1->>'adult'",
        json!({"adult": adult}),
    )
}

/// The questions whose time is up, and counts that no limit needs any more.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM help_question WHERE at <= ?1->>'old'",
        json!({"old": oldest(change)}),
    )?;
    change.run(
        "DELETE FROM help_day WHERE day < ?1->>'today'",
        json!({"today": change.now.today()}),
    )?;
    change.run(
        "DELETE FROM help_month WHERE month < ?1->>'month'",
        json!({"month": month(change.now)}),
    )
}

/// Whatever was asked then or before is gone.
const fn oldest(look: &Look) -> i64 {
    look.now.at.0 - KEEP_S
}

/// What is sealed of a question.
#[derive(Serialize, Deserialize)]
struct Words {
    text: String,
    answer: Option<String>,
    suggestions: Vec<Suggestion>,
}

impl Words {
    fn close(&self, change: &Change, id: Uuid) -> Result<String, Fault> {
        let words = serde_json::to_string(self)?;
        change.seal(QUESTION)?.close_text(&id.to_string(), &words)
    }
}

#[derive(Deserialize)]
struct Question {
    id: Uuid,
    at: i64,
    service: HelpService,
    state: State,
    problem: Option<Problem>,
    parts: Vec<HelpPart>,
    words: String,
}

/// A parent's own, the oldest first.
fn questions(look: &Look, adult: Uuid, only: Option<Uuid>) -> Result<Vec<Question>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'at', at, 'service', service, 'state', state, 'problem', problem,
             'parts', json(parts), 'words', words) AS json
         FROM help_question
         WHERE adult = ?1->>'adult' AND at > ?1->>'old' AND (?1->>'only' IS NULL OR id = ?1->>'only')
         ORDER BY at, rowid",
        json!({"adult": adult, "old": oldest(look), "only": only}),
    )
}

fn question(look: &Look, adult: Uuid, id: Uuid) -> Result<Question, Fault> {
    let found = questions(look, adult, Some(id))?.pop();
    found.ok_or_else(not_found)
}

impl Question {
    /// Its answer can still come.
    fn is_open(&self, look: &Look) -> bool {
        self.state == State::Asked && self.at > look.now.at.0 - CUT_OFF_S
    }

    fn words(&self, change: &Change) -> Result<Words, Fault> {
        let words = change
            .seal(QUESTION)?
            .open_text(&self.id.to_string(), &self.words)?;
        Ok(serde_json::from_str(&words)?)
    }

    fn shown(self, change: &Change) -> Result<HelpQuestion, Fault> {
        let words = self.words(change)?;
        let cut_off = self.state == State::Asked && !self.is_open(change);
        Ok(HelpQuestion {
            answer: words.answer,
            at: timestamp(Moment(self.at))?,
            id: self.id,
            looked_at: self.parts,
            problem: if cut_off {
                Some(Problem::Unfinished)
            } else {
                self.problem
            },
            service: Some(self.service),
            state: if cut_off { State::Failed } else { self.state },
            suggestions: words
                .suggestions
                .into_iter()
                .map(Suggestion::shown)
                .collect(),
            text: words.text,
        })
    }
}

/// How it stands. The record of the command (`commands.rs`) keeps none of it.
fn told(change: &Change, caller: &Caller, id: Uuid) -> Result<Answer, Fault> {
    let question = question(change, must(caller.adult)?, id)?;
    Ok(Answer {
        question: Some(id),
        ..ok(&question.shown(change)?)?
    })
}

/// The same for a command that comes a second time.
pub fn again(change: &Change, caller: &Caller, id: Uuid) -> Result<String, Fault> {
    must(told(change, caller, id)?.json)
}

/// Stores a question and counts it, before anything is sent. It stays counted if it fails.
fn begin(change: &Change, caller: &Caller, text: String) -> Result<Answer, Fault> {
    let setup = ready(change)?;
    let adult = must(caller.adult)?;
    let mut others = questions(change, adult, None)?.into_iter();
    if others.any(|other| other.is_open(change)) {
        let words = "Wait for the answer to your last question.";
        return refuse(422, "one_at_a_time", words);
    }
    let today = json!({"adult": adult, "day": change.now.today()});
    let so_far: Option<i64> = change.one(
        "SELECT CAST(questions AS TEXT) AS json FROM help_day WHERE adult = ?1->>'adult' AND day = ?1->>'day'",
        today.clone(),
    )?;
    if so_far.unwrap_or(0) >= A_DAY {
        let words = format!("That were {A_DAY} questions today. Ask again tomorrow.");
        return refuse(422, "enough_today", words);
    }
    let so_far: i64 = used(change)?.iter().map(|used| used.questions).sum();
    if so_far >= setup.questions {
        let words = "The family has asked all of this month's questions.";
        return refuse(422, "enough_this_month", words);
    }
    change.run(
        "INSERT INTO help_day (adult, day, questions) VALUES (?1->>'adult', ?1->>'day', 1)
         ON CONFLICT DO UPDATE SET questions = questions + 1",
        today,
    )?;
    let (service, _) = setup.open(change)?;
    count(change, &service, 1, (0, 0))?;

    let id = change.new_id()?;
    let words = Words {
        text,
        answer: None,
        suggestions: Vec::new(),
    };
    change.run(
        "INSERT INTO help_question (id, adult, at, service, state, parts, words)
         VALUES (?1->>'id', ?1->>'adult', ?1->>'now', ?1->>'service', 'asked', '[]', ?1->>'words')",
        json!({
            "id": id, "adult": adult, "now": change.now.at.0, "service": setup.service,
            "words": words.close(change, id)?,
        }),
    )?;
    change.later(Kind::ForgetHelp, &id.to_string(), change.now.at + KEEP_S)?;
    told(change, caller, id)
}

fn count(
    change: &Change,
    service: &Service,
    questions: i64,
    (input, output): (i64, i64),
) -> Result<(), Fault> {
    change.run(
        "INSERT INTO help_month (month, service, model, questions, input, output)
         VALUES (?1->>'month', ?1->>'service', ?1->>'model', ?1->>'questions', ?1->>'input', ?1->>'output')
         ON CONFLICT DO UPDATE SET questions = questions + excluded.questions, input = input + excluded.input,
             output = output + excluded.output",
        json!({
            "month": month(change.now), "service": service.kind, "model": service.model,
            "questions": questions, "input": input.max(0), "output": output.max(0),
        }),
    )
}

/// Gets the answer to a question that `begin` has stored.
async fn ask(household: &Household, asked: &Asked, id: Uuid) -> Result<Answer, Fault> {
    let talked = talk(household, asked, id).await;
    let now = household.now()?;
    household.change(&now, |change| match talked {
        Ok(()) => Ok(()),
        // Somebody said no meanwhile, or the caller is out. Or it was our mistake, which has been logged.
        Err(_) => fail(change, id, Problem::Unfinished),
    })?;
    let (.., caller) = household.admit(asked, &now)?;
    household.change(&now, |change| told(change, &caller, id))
}

/// One request to learn which parts the service needs to see, one with those parts, and one more when it was busy or
/// didn't get the shape of its answer right.
async fn talk(household: &Household, asked: &Asked, id: Uuid) -> Result<(), Fault> {
    let version = household.change(&household.now()?, |change| Ok(ready(change)?.version))?;
    let mut wants: Option<Wants> = None;
    let mut waited = false;
    loop {
        let step = look_again(household, asked, |change, caller| {
            still_wanted(change, caller, id, version)?;
            Step::new(change, caller, id, wants.as_ref())
        })?;
        let Step {
            service,
            key,
            message,
            shape,
            children,
        } = &step;
        let heard = service.ask(key, INSTRUCTIONS, message, shape).await?;
        household.change(&household.now()?, |change| {
            count(change, service, 0, heard.used)
        })?;
        if let Some(wait) = heard.again.filter(|_| !waited) {
            waited = true;
            Delay::from(wait).await;
            continue;
        }
        let first = wants.is_none();
        wants = look_again(household, asked, |change, caller| {
            still_wanted(change, caller, id, version)?;
            let said = match heard.said {
                Ok(said) => ai::json_in(&said),
                Err(problem) => {
                    fail(change, id, problem)?;
                    return Ok(None);
                }
            };
            let Some(said) = said else {
                fail(change, id, Problem::Unfinished)?;
                return Ok(None);
            };
            if first {
                let wants = Wants::read(&said, change.now.today());
                if !wants.parts.is_empty() {
                    return Ok(Some(wants));
                }
            }
            finish(change, caller, id, &said, children)?;
            Ok(None)
        })?;
        if wants.is_none() {
            return Ok(());
        }
    }
}

/// While the service thought about it other calls ran: the caller can be out, and everything can have changed.
fn look_again<T>(
    household: &Household,
    asked: &Asked,
    work: impl FnOnce(&Change, &Caller) -> Result<T, Fault>,
) -> Result<T, Fault> {
    let now = household.now()?;
    let (.., caller) = household.admit(asked, &now)?;
    household.change(&now, |change| work(change, &caller))
}

/// Everybody's yes, the same setup, and a question that nobody has deleted.
fn still_wanted(change: &Change, caller: &Caller, id: Uuid, version: i64) -> Result<(), Fault> {
    let same = ready(change)?.version == version;
    match same && question(change, must(caller.adult)?, id)?.is_open(change) {
        true => Ok(()),
        false => Err(not_found()),
    }
}

/// One request.
struct Step {
    service: Service,
    key: Key,
    message: String,
    shape: Value,
    /// Behind the codes in the message.
    children: Vec<Uuid>,
}

impl Step {
    fn new(
        change: &Change,
        caller: &Caller,
        id: Uuid,
        wants: Option<&Wants>,
    ) -> Result<Self, Fault> {
        let (service, key) = ready(change)?.open(change)?;
        let mut before = Vec::new();
        let mut text = None;
        for question in questions(change, must(caller.adult)?, None)? {
            let words = question.words(change)?;
            if question.id == id {
                text = Some(words.text);
            } else if let Some(answer) = words.answer {
                before.push(json!({"question": words.text, "answer": answer}));
            }
        }
        // The newest are worth the most.
        before.reverse();
        before.truncate(BEFORE);
        let (mut before, _) = Room(BEFORE_BYTES).take(before);
        before.reverse();

        let today = change.now.today();
        let mut message = json!({
            "question": must(text)?, "today": today, "weekday": family::weekday(today), "before": before,
        });
        let shape = match wants {
            None => family::wants_shape(),
            Some(_) => family::says_shape(),
        };
        let mut children = Vec::new();
        if let (Some(wants), Some(all)) = (wants, message.as_object_mut()) {
            let sent = Value::from(all.clone()).to_string();
            let room = service.room(INSTRUCTIONS, &sent, &shape);
            let seen = family::family(change, caller, wants, room)?;
            all.insert("family".into(), seen.shown);
            all.insert("leftOut".into(), seen.left_out);
            children = seen.children;
            // Noted before they are sent.
            change.run(
                "UPDATE help_question SET parts = ?1->'parts' WHERE id = ?1->>'id'",
                json!({"id": id, "parts": wants.parts}),
            )?;
        }
        Ok(Self {
            service,
            key,
            message: message.to_string(),
            shape,
            children,
        })
    }
}

/// Stores what the service said, and those of its suggestions that could be added.
fn finish(
    change: &Change,
    caller: &Caller,
    id: Uuid,
    said: &Value,
    children: &[Uuid],
) -> Result<(), Fault> {
    let answer = said.get("answer").and_then(Value::as_str);
    let answer = family::plain(answer.unwrap_or_default());
    let answer = answer.trim();
    if answer.is_empty() {
        return fail(change, id, Problem::Unfinished);
    }
    let question = question(change, must(caller.adult)?, id)?;
    let words = Words {
        answer: Some(answer.chars().take(LONGEST).collect()),
        suggestions: family::suggestions(change, said, children)?,
        ..question.words(change)?
    };
    change.run(
        "UPDATE help_question SET state = 'answered', words = ?1->>'words' WHERE id = ?1->>'id'",
        json!({"id": id, "words": words.close(change, id)?}),
    )
}

fn fail(change: &Change, id: Uuid, problem: Problem) -> Result<(), Fault> {
    change.run(
        "UPDATE help_question SET state = 'failed', problem = ?1->>'problem'
         WHERE id = ?1->>'id' AND state = 'asked'",
        json!({"id": id, "problem": problem}),
    )
}

/// A parent's tap: what was suggested, exactly as it was shown.
fn add(change: &Change, caller: &Caller, id: Uuid, suggestion: Uuid) -> Result<Answer, Fault> {
    let question = question(change, must(caller.adult)?, id)?;
    let mut words = question.words(change)?;
    let mut all = words.suggestions.iter_mut();
    let one = all.find(|one| one.id == suggestion).ok_or_else(not_found)?;
    if one.added {
        return refuse(409, "already_added", "This is added already.");
    }
    family::add(change, caller, &one.what)?;
    one.added = true;
    change.run(
        "UPDATE help_question SET words = ?1->>'words' WHERE id = ?1->>'id'",
        json!({"id": id, "words": words.close(change, id)?}),
    )?;
    told(change, caller, id)
}
