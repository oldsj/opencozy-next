//! One family: everything it has, in one database that only this object opens. It decides who may do
//! what, and one call runs at a time. `cloud/README.md` says how to add an area.
mod adults;
mod backup;
mod bank;
mod calendar;
mod chores;
pub mod claude;
mod claude_proposals;
pub mod claude_tools;
mod commands;
mod credentials;
pub mod devices;
pub mod displays;
mod ending;
mod erase;
mod export;
mod google;
mod help;
mod help_family;
mod house;
mod house_copy;
mod import;
mod inbox;
mod jobs;
mod keys;
mod learning;
mod line;
mod live;
#[cfg(feature = "local")]
mod local;
mod locks;
mod meals;
mod notices;
mod operator;
mod people;
mod points;
mod push;
mod restore;
mod rewards;
mod screen_time;
pub mod sessions;
mod since_switch;
mod thin;
mod tiles;
mod today;
mod tvs;
mod views;
mod wakes;
mod web_filter;
mod work;

use crate::{
    answer::Answer,
    door::Shown,
    fault::{Fault, not_found, refuse, refused},
    objects,
    runtime::now_ms,
    seal::Seal,
    store::{Area, Store},
};
use api::{
    Found, Invalid, Operation, Parameters,
    access::{Kind, Refused, Rule},
    requests::{BackupRead, CalendarRead, Request as Wanted, TvsRead},
    types::DevicePairRequest,
};
pub use backup::open as open_backup;
use credentials::Caller;
pub use restore::moved;
use rules::{Moment, Now};
use serde::{Deserialize, Serialize};
use std::cell::{Cell, RefCell};
use uuid::Uuid;
use work::{Change, Effects, Look};
use worker::{
    DurableObject, Env, Error, Request, Response, Result as WorkerResult, State, Storage,
    WebSocket, WebSocketIncomingMessage, durable_object,
};

/// Every part that has tables. One line per area, by name: so two branches rarely touch the same place.
const AREAS: &[Area] = &[
    ("backup", backup::STEPS),
    ("bank", bank::STEPS),
    ("calendar", calendar::STEPS),
    ("chores", chores::STEPS),
    ("claude", claude::STEPS),
    ("commands", commands::STEPS),
    ("credentials", credentials::STEPS),
    ("devices", devices::STEPS),
    ("displays", displays::STEPS),
    ("ending", ending::STEPS),
    ("google", google::STEPS),
    ("help", help::STEPS),
    ("jobs", jobs::STEPS),
    ("learning", learning::STEPS),
    #[cfg(feature = "local")]
    ("local", local::STEPS),
    ("locks", locks::STEPS),
    ("meals", meals::STEPS),
    ("people", people::STEPS),
    ("points", points::STEPS),
    ("push", push::STEPS),
    ("rewards", rewards::STEPS),
    ("screen_time", screen_time::STEPS),
    ("sessions", sessions::STEPS),
    ("since_switch", since_switch::STEPS),
    ("thin", thin::STEPS),
    ("tiles", tiles::STEPS),
    ("tvs", tvs::STEPS),
    ("views", views::STEPS),
    ("web_filter", web_filter::STEPS),
    ("keys", keys::STEPS), // needs the tables of all others
];

/// Answers a GET. One line per tag of the contract.
fn read(look: &Look, caller: &Caller, wanted: Wanted) -> Result<Answer, Fault> {
    match wanted {
        Wanted::AdultsRead(wanted) => adults::read(look, caller, wanted),
        Wanted::AuthRead(wanted) => people::read_me(look, caller, wanted),
        Wanted::BackupRead(BackupRead::GetHouseTotals) => house_copy::totals(look, caller),
        Wanted::CalendarRead(wanted) => calendar::read(look, caller, wanted),
        Wanted::ChildrenRead(wanted) => people::read_children(look, caller, wanted),
        Wanted::ChoresRead(wanted) => chores::read(look, caller, wanted),
        Wanted::CredentialsRead(wanted) => keys::read(look, caller, wanted),
        Wanted::DevicesRead(wanted) => devices::read(look, caller, wanted),
        Wanted::DisplaysRead(wanted) => displays::read(look, caller, wanted),
        Wanted::HouseholdRead(wanted) => people::read_household(look, caller, wanted),
        Wanted::InboxRead(wanted) => inbox::read(look, caller, wanted),
        Wanted::LearningRead(wanted) => learning::read(look, caller, wanted),
        Wanted::LiveRead(_) => refuse(426, "upgrade_required", "Open this as a WebSocket."),
        Wanted::MealsRead(wanted) => meals::read(look, caller, wanted),
        Wanted::PhonesRead(wanted) => sessions::read(look, caller, wanted),
        Wanted::PointsRead(wanted) => points::read(look, caller, wanted),
        Wanted::RewardsRead(wanted) => rewards::read(look, caller, wanted),
        Wanted::ScreentimeRead(wanted) => screen_time::read(look, caller, wanted),
        Wanted::TilesRead(wanted) => tiles::read(look, caller, wanted),
        Wanted::TodayRead(wanted) => today::read(look, caller, wanted),
        Wanted::TvsRead(wanted) => tvs::read(look, caller, wanted),
        Wanted::ViewsRead(wanted) => views::read(look, caller, wanted),
        _ => not_ready(),
    }
}

/// Does everything else. One line per tag of the contract.
fn change(change: &Change, caller: &Caller, wanted: Wanted) -> Result<Answer, Fault> {
    match wanted {
        Wanted::AdultsChange(wanted) => adults::change(change, caller, wanted),
        Wanted::AuthChange(wanted) => sessions::change_browsers(change, caller, wanted),
        Wanted::CalendarChange(wanted) => calendar::change(change, caller, wanted),
        Wanted::ChildrenChange(wanted) => people::change_children(change, caller, wanted),
        Wanted::ChoresChange(wanted) => chores::change(change, caller, wanted),
        Wanted::ClaudeChange(wanted) => claude::change(change, caller, &wanted),
        Wanted::CredentialsChange(wanted) => keys::change(change, caller, wanted),
        Wanted::DevicesChange(wanted) => devices::change(change, caller, wanted),
        Wanted::DisplaysChange(wanted) => displays::change(change, caller, wanted),
        Wanted::HelpChange(wanted) => help::change(change, caller, wanted),
        Wanted::HouseholdChange(wanted) => people::change_household(change, caller, wanted),
        Wanted::InboxChange(wanted) => inbox::change(change, caller, wanted),
        Wanted::LearningChange(wanted) => learning::change(change, caller, wanted),
        Wanted::MealsChange(wanted) => meals::change(change, caller, wanted),
        Wanted::PhonesChange(wanted) => sessions::change(change, caller, wanted),
        Wanted::PointsChange(wanted) => points::change(change, caller, wanted),
        Wanted::RewardsChange(wanted) => rewards::change(change, caller, wanted),
        Wanted::ScreentimeChange(wanted) => screen_time::change(change, caller, wanted),
        Wanted::TilesChange(wanted) => tiles::change(change, caller, wanted),
        Wanted::TodayChange(wanted) => today::change(change, caller, wanted),
        Wanted::TvsChange(wanted) => tvs::change(change, caller, wanted),
        Wanted::ViewsChange(wanted) => views::change(change, caller, wanted),
        _ => not_ready(),
    }
}

/// What the contract has and nobody has written yet: 501 `not_ready`. Whoever writes one takes its
/// line out. Nothing waits now.
pub const NOT_READY: &[Operation] = &[];

/// Everything that the Worker asks of a household.
#[derive(Serialize, Deserialize)]
pub enum Call {
    /// A request for `/api`: `Answer`.
    Ask(Asked),
    /// The same for `openLive` and `openHouseLine`, opened as a WebSocket: the socket, or why not as `Answer`.
    Listen(Asked),
    /// Somebody came through `/signin`: their session or code, or nothing if no parent here has this address.
    Enter {
        address: String,
        gives: sessions::Gives,
    },
    /// The iPhone app has a code: `Answer`.
    Swap {
        code: String,
        challenge: String,
        name: String,
    },
    /// A child's new device has an offer to be paired: `Answer`.
    Pair(DevicePairRequest),
    /// A device's link to its child's page: the token of that page, or nothing if the link is over.
    OpenPage(String),
    /// A wall waits behind this door: `Answer` once it is one of the family's.
    Claim(String),
    /// The session behind this door ends: `Answer`.
    SignOut(String),
    /// A message from the Claude of the parent with this address: `claude::Reply`.
    Claude {
        address: String,
        wish: claude_tools::Wish,
    },
    /// What only the operator asks: `Answer`.
    Operator(operator::Call),
    /// Another object of this family takes this one's place: `Answer`. The operator can't ask it.
    Rest,
    /// Another object would erase its copy of this family: what this one has of it, if it is awake with the same one.
    Has(Uuid),
    #[cfg(feature = "local")]
    Local(local::Call),
}

/// A request as it came, so that the household can check all of it by itself.
#[derive(Clone, Serialize, Deserialize)]
pub struct Asked {
    pub method: String,
    /// What comes after `/api`.
    pub path: String,
    pub query: String,
    pub body: String,
    /// The `Idempotency-Key`.
    pub key: Option<String>,
    pub shown: Shown,
    /// For `createDisplay`: the door of the wall that shows this code, as the Directory knows it.
    pub wall: Option<String>,
    /// From a wall's browser: its network, as a keyed hash.
    pub network: Option<String>,
}

#[durable_object]
pub struct Household {
    state: State,
    env: Env,
    store: Store,
    effects: RefCell<Effects>,
    /// How often this copy of the object has closed all lines of the house (`line.rs`).
    lines_closed: Cell<u32>,
}

impl DurableObject for Household {
    fn new(state: State, env: Env) -> Self {
        let store = Store::open_filled(&state, AREAS);
        live::answer_pings(&state);
        Self {
            state,
            env,
            store,
            effects: RefCell::default(),
            lines_closed: Cell::default(),
        }
    }

    async fn fetch(&self, mut request: Request) -> WorkerResult<Response> {
        let call = objects::asked(objects::HOUSEHOLD, &self.state, &self.env, &mut request).await;
        let call = match call {
            Ok(call) => call,
            Err(fault) => return objects::answer::<()>(Err(fault)),
        };
        match call {
            Call::Operator(call) => {
                objects::answer(Ok(operator::answer(self, call, &mut request).await))
            }
            #[cfg(feature = "local")]
            Call::Local(call) => objects::answer(self.local(call).await),
            // Nobody is here, or not any more. The Worker looks again where the family is.
            _ if self.store.is_empty() => objects::gone(),
            Call::Rest => {
                objects::answer(Ok(restore::rest(self).await.unwrap_or_else(Answer::from)))
            }
            _ if matches!(restore::resting(&self.store), Ok(true)) => objects::gone(),
            Call::Has(family) => objects::answer(erase::has(&self.store, family)),
            Call::Ask(asked) => objects::answer(Ok(self.ask(asked).await)),
            Call::Listen(asked) => match self.listen(&asked).await {
                Ok(socket) => Ok(socket),
                Err(fault) => objects::answer(Ok(Answer::from(fault))),
            },
            Call::Enter { address, gives } => objects::answer(
                self.once(|change| sessions::enter(change, &address, gives))
                    .await,
            ),
            Call::Swap {
                code,
                challenge,
                name,
            } => {
                let swap = |change: &Change| sessions::swap(change, &code, &challenge, &name);
                objects::answer(self.once(swap).await)
            }
            Call::Pair(wanted) => {
                let answer = devices::pair(self, &wanted).await;
                objects::answer(Ok(answer.unwrap_or_else(Answer::from)))
            }
            Call::OpenPage(door) => {
                objects::answer(self.once(|change| devices::open_page(change, &door)).await)
            }
            Call::Claim(door) => {
                let now = self.now();
                objects::answer(
                    now.and_then(|now| displays::claim(&Look::new(&self.store, &now), &door)),
                )
            }
            Call::Claude { address, wish } => {
                let reply = claude::answer(self, &address, &wish);
                self.settle().await;
                objects::answer(reply)
            }
            Call::SignOut(door) => {
                objects::answer(self.once(|change| sessions::sign_out(change, &door)).await)
            }
        }
    }

    async fn alarm(&self) -> WorkerResult<Response> {
        if self.store.is_empty() {
            return Response::empty(); // it was erased while its jobs ran
        }
        // After an error the runtime calls again by itself. Otherwise the next job would wait for somebody
        // to change something.
        let done = jobs::run_due(self).await;
        done.map_err(|_| "the jobs didn't run".into())
            .and_then(|()| Response::empty())
    }

    /// Whoever listens has nothing to say but `ping`, which doesn't get here. Only the house has one more word.
    async fn websocket_message(
        &self,
        socket: WebSocket,
        message: WebSocketIncomingMessage,
    ) -> WorkerResult<()> {
        if line::is_one(&self.state.get_tags(&socket)) {
            line::heard(self, &socket, &message).await;
        } else {
            live::hang_up(&socket);
        }
        Ok(())
    }

    async fn websocket_close(
        &self,
        _: WebSocket,
        _: usize,
        _: String,
        _: bool,
    ) -> WorkerResult<()> {
        Ok(()) // the runtime has answered it
    }

    async fn websocket_error(&self, _: WebSocket, _: Error) -> WorkerResult<()> {
        Ok(())
    }
}

impl Household {
    /// The time and what this family's calendar says about it. Read once for each change.
    fn now(&self) -> Result<Now, Fault> {
        restore::awake(&self.store)?;
        people::now(&self.store, self.at()?)
    }

    fn at(&self) -> Result<Moment, Fault> {
        Ok(Moment::from_millis(now_ms() + self.shifted()? * 1000))
    }

    /// How many seconds a test has moved this household's clock.
    #[cfg(not(feature = "local"))]
    #[expect(clippy::unnecessary_wraps, reason = "in the local build it reads it")]
    const fn shifted(&self) -> Result<i64, Fault> {
        Ok(0)
    }

    #[cfg(feature = "local")]
    fn shifted(&self) -> Result<i64, Fault> {
        local::shifted(&self.store)
    }

    /// Seals and opens this family's secrets for one purpose.
    fn seal(&self, purpose: &'static str) -> Result<Seal, Fault> {
        Seal::new(&self.env, people::id(&self.store)?, purpose)
    }

    fn storage(&self) -> Storage {
        self.state.storage()
    }

    /// Stores everything that `work` changes, or nothing of it. What has to happen outside comes
    /// after, in `settle`.
    fn change<T>(
        &self,
        now: &Now,
        work: impl FnOnce(&Change) -> Result<T, Fault>,
    ) -> Result<T, Fault> {
        let change = Change::new(&self.store, &self.env, now);
        let done = self.store.together(|| work(&change))?;
        self.effects.borrow_mut().add(change.into_effects());
        Ok(done)
    }

    /// Tells the screens what changed, sets the alarm for the next job, and lets the Directory know
    /// about new and closed doors.
    async fn settle(&self) {
        let effects = self.effects.take();
        live::end(&self.state, &effects.ended);
        if let Ok(at) = self.at() {
            live::tell(&self.state, &effects.told, at);
        }
        line::tell(self, &effects.told); // before anything waits: it may take time away
        if effects.jobs {
            let _ = jobs::set_alarm(self).await; // it has logged why. The next change sets it
        }
        if effects.doors {
            let _ = credentials::send_doors(self).await; // the job tries again
        }
    }

    /// One change on its own.
    async fn once<T>(&self, work: impl FnOnce(&Change) -> Result<T, Fault>) -> Result<T, Fault> {
        let done = self.now().and_then(|now| self.change(&now, work));
        self.settle().await;
        done
    }

    async fn ask(&self, asked: Asked) -> Answer {
        let answer = self.answer(&asked).await;
        self.settle().await;
        answer.unwrap_or_else(Answer::from)
    }

    async fn answer(&self, asked: &Asked) -> Result<Answer, Fault> {
        if !credentials::signature_fits(&self.store, asked, self.at()?).await? {
            return Err(sign_in_first());
        }
        match api::find(&asked.method, &asked.path) {
            Found::Operation(Operation::AddAdult | Operation::UpdateAdult, _) => {
                let (operation, parameters, _) = self.admit(asked, &self.now()?)?;
                adults::claim_for(self, &wanted(asked, operation, &parameters)?).await?;
            }
            Found::Operation(Operation::GoogleCallback | Operation::ListGoogleCalendars, _) => {
                return google::answer(self, asked).await;
            }
            Found::Operation(Operation::AskHelp | Operation::SetUpHelp, _) => {
                return help::answer(self, asked).await;
            }
            Found::Operation(Operation::GetHouseBackup, _) => {
                return house_copy::backup(self, asked).await;
            }
            _ => {}
        }
        // From here to the end of `decide` nothing waits, so nothing else happens in this household
        // between the check and the change. Whoever was in before `claim` can be out by now.
        self.decide(asked)
    }

    async fn listen(&self, asked: &Asked) -> Result<Response, Fault> {
        // First for every one of them: `admit` notes that a device was seen.
        if !credentials::signature_fits(&self.store, asked, self.at()?).await? {
            return Err(sign_in_first());
        }
        if let Found::Operation(Operation::OpenHouseLine, _) = api::find(&asked.method, &asked.path)
        {
            return line::open(self, asked).await;
        }
        // Nothing waits between the check and the open socket, or the credential could end unnoticed.
        let now = self.now()?;
        let (_, _, caller) = self.admit(asked, &now)?;
        let socket = live::open(&self.state, &caller, now.at);
        self.settle().await; // parents may have to hear about the wall's network
        socket
    }

    /// Who asks for what, if they may.
    fn admit(&self, asked: &Asked, now: &Now) -> Result<(Operation, Parameters, Caller), Fault> {
        let Found::Operation(operation, parameters) = api::find(&asked.method, &asked.path) else {
            return Err(not_found());
        };
        let look = Look::new(&self.store, now);
        let caller = credentials::find(&self.store, now, asked)?.ok_or_else(sign_in_first)?;
        allowed(&look, operation.rule(), &parameters, &caller)?;
        displays::notice_network(self, now, &caller, asked)?;
        Ok((operation, parameters, caller))
    }

    fn decide(&self, asked: &Asked) -> Result<Answer, Fault> {
        let now = self.now()?;
        let (operation, parameters, caller) = self.admit(asked, &now)?;
        let rule = operation.rule();
        let look = Look::new(&self.store, &now);
        if NOT_READY.contains(&operation) {
            return not_ready();
        }
        let wanted = wanted(asked, operation, &parameters)?;
        if rule.command {
            return commands::once(self, &now, &caller, asked, rule, |work| {
                change(work, &caller, wanted)
            });
        }
        match (asked.method.as_str(), wanted) {
            // What a child's device hears here is stored, because it goes by it also without us.
            ("GET", Wanted::ScreentimeRead(wanted)) if caller.kind == Kind::Device => self
                .change(&now, |work| {
                    screen_time::read_as_device(work, &caller, wanted)
                }),
            // That the house asked is noted.
            ("GET", Wanted::TvsRead(TvsRead::TvAllowances)) => self.change(&now, house::allowances),
            // Whether Google is set up is in the settings.
            ("GET", Wanted::CalendarRead(CalendarRead::ListGoogleConnections)) => {
                self.change(&now, google::list)
            }
            // So is a parent's own Claude, and what it proposed is sealed.
            ("GET", Wanted::ClaudeRead(wanted)) => {
                self.change(&now, |work| claude::read(work, &caller, &wanted))
            }
            // So is AI help, and what was asked there is sealed.
            ("GET", Wanted::HelpRead(wanted)) => {
                self.change(&now, |work| help::read(work, &caller, wanted))
            }
            ("GET", wanted) => read(&look, &caller, wanted),
            (_, wanted) => self.change(&now, |work| change(work, &caller, wanted)),
        }
    }
}

fn wanted(asked: &Asked, operation: Operation, parameters: &Parameters) -> Result<Wanted, Fault> {
    let body = asked.body.as_bytes();
    api::read(operation, parameters, &asked.query, body).map_err(invalid)
}

/// The contract's rule for this operation, and whether the child in the path is one of this caller's.
/// Another family's child doesn't exist here.
fn allowed(
    look: &Look,
    rule: &Rule,
    parameters: &Parameters,
    caller: &Caller,
) -> Result<(), Fault> {
    let allowed = rule.allows(Some(api::access::Caller {
        kind: caller.kind,
        scopes: &caller.scopes,
        signed_in_recently: caller.signed_in_recently(look.now),
    }));
    allowed.map_err(|no| match no {
        Refused::SignIn => sign_in_first(),
        Refused::NotAllowed => refused(403, "forbidden", "You can't do this."),
        Refused::SignInAgain => refused(
            403,
            "reauthentication_required",
            "Sign in again to continue.",
        ),
    })?;
    match rule.child_in(parameters) {
        Ok(None) => Ok(()),
        Ok(Some(child)) if caller.may_act_for(child) => people::child(look, child).map(|_| ()),
        _ => Err(not_found()),
    }
}

pub fn sign_in_first() -> Fault {
    refused(401, "unauthorized", "Sign in to continue.")
}

pub fn not_started() -> Fault {
    refused(409, "not_started", "Your family hasn't moved here yet.")
}

pub fn not_ready<T>() -> Result<T, Fault> {
    refuse(501, "not_ready", "This part isn't ready yet.")
}

pub fn invalid(why: Invalid) -> Fault {
    refused(400, "invalid_request", why.0)
}
