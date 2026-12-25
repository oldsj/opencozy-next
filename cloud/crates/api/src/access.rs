//! Who may call what. The contract says it in the `x-` fields of each operation; this is the only
//! place that decides it.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Everybody who can call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    /// A parent in the web app.
    Adult,
    /// A parent's phone.
    Phone,
    /// A screen on the wall.
    Display,
    /// A child's device, in its own app.
    Device,
    /// The child's page on that device.
    DeviceWeb,
    /// A program, such as Home Assistant.
    Service,
    /// An assistant that acts for a parent.
    Assistant,
}

/// One operation of the contract.
#[derive(Debug)]
pub struct Rule {
    pub id: &'static str,
    pub method: &'static str,
    pub path: &'static str,
    /// Empty when it is open to everybody.
    pub actors: &'static [Kind],
    /// What a service or an assistant needs, all of them.
    pub scopes: &'static [&'static str],
    /// What a display needs, all of them.
    pub display_scopes: &'static [&'static str],
    /// The path's parameter that names a child.
    pub child: Option<&'static str>,
    /// An adult must have signed in a few minutes ago.
    pub recent_sign_in: bool,
    /// Done once for each `Idempotency-Key`.
    pub command: bool,
    /// Its answer is kept, and given again to the same command.
    pub recorded: bool,
    pub body_limit: usize,
}

/// What the decision needs to know about whoever calls.
#[derive(Clone, Copy, Debug)]
pub struct Caller<'a> {
    pub kind: Kind,
    pub scopes: &'a [String],
    pub signed_in_recently: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Nobody, or somebody whose access has ended.
    SignIn,
    NotAllowed,
    SignInAgain,
}

impl Rule {
    pub const fn is_public(&self) -> bool {
        self.actors.is_empty()
    }

    /// Whether this caller may do it at all. A child in the path is a second question, because only
    /// the household knows whose child it is and whom the caller may act for.
    pub fn allows(&self, caller: Option<Caller>) -> Result<(), Refused> {
        if self.is_public() {
            return Ok(());
        }
        let caller = caller.ok_or(Refused::SignIn)?;
        let needs = match caller.kind {
            Kind::Service | Kind::Assistant => self.scopes,
            Kind::Display => self.display_scopes,
            Kind::Adult | Kind::Phone | Kind::Device | Kind::DeviceWeb => &[],
        };
        let has = |scope: &&str| caller.scopes.iter().any(|own| own == scope);
        if !self.actors.contains(&caller.kind) || !needs.iter().all(has) {
            return Err(Refused::NotAllowed);
        }
        if self.recent_sign_in && !caller.signed_in_recently {
            return Err(Refused::SignInAgain);
        }
        Ok(())
    }

    /// The child that the path names, if the operation is about one. `Err` when it can't be anybody.
    pub fn child_in(&self, parameters: &crate::Parameters) -> Result<Option<Uuid>, crate::Invalid> {
        self.child.map(|name| parameters.read(name)).transpose()
    }
}
