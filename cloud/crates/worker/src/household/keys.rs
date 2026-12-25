//! Keys for programs: the house's, each for one thing, and those of assistants, which act for a
//! parent. A key is shown once and works until a parent removes it.
use super::{
    credentials::{self, Caller, New},
    people,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, not_found, refuse, refused},
};
use api::{
    Operation,
    access::Kind,
    requests::{CredentialsChange, CredentialsRead},
    types::{
        CreateCredentialAnswer, CreateCredentialBody, CreateCredentialBodyKind, Credential,
        ListCredentialsAnswer,
    },
};
use serde_json::json;
use uuid::Uuid;

pub fn read(look: &Look, caller: &Caller, wanted: CredentialsRead) -> Result<Answer, Fault> {
    match wanted {
        CredentialsRead::ListCredentials => ok(&ListCredentialsAnswer {
            items: keys(look, None)?,
        }),
        CredentialsRead::GetOwnCredential => ok(&key(look, caller.id)?),
    }
}

pub fn change(
    change: &Change,
    caller: &Caller,
    wanted: CredentialsChange,
) -> Result<Answer, Fault> {
    match wanted {
        CredentialsChange::CreateCredential { body } => create(change, caller, &body),
        CredentialsChange::RevokeCredential { credential_id } => {
            let key = key(change, credential_id)?;
            let kinds = [Kind::Service, Kind::Assistant];
            credentials::remove(change, &kinds, &key.id.to_string())?;
            nothing()
        }
    }
}

/// One of them or all, oldest first.
fn keys(look: &Look, only: Option<Uuid>) -> Result<Vec<Credential>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'kind', kind, 'name', name, 'scopes', json(scopes),
            'allChildren', json(iif(children IS NULL, 'true', 'false')),
            'childIds', json(coalesce(children, '[]')), 'awardRuleIds', json('[]'),
            'createdAt', strftime('%FT%TZ', created, 'unixepoch')) AS json
         FROM credential WHERE kind IN ('service', 'assistant') AND id = coalesce(?1->>'only', id)
         ORDER BY created, rowid",
        json!({"only": only}),
    )
}

fn key(look: &Look, id: Uuid) -> Result<Credential, Fault> {
    keys(look, Some(id))?.pop().ok_or_else(not_found)
}

fn create(change: &Change, caller: &Caller, body: &CreateCredentialBody) -> Result<Answer, Fault> {
    let kind = match body.kind {
        CreateCredentialBodyKind::Service => Kind::Service,
        CreateCredentialBodyKind::Assistant => Kind::Assistant,
    };
    let known = |scope: &String| {
        let mut rules = Operation::ALL.iter().map(|operation| operation.rule());
        rules.any(|rule| rule.actors.contains(&kind) && rule.scopes.contains(&scope.as_str()))
    };
    if !body.scopes.iter().all(known) {
        let words = "This kind of key can't have that permission.";
        return refuse(400, "unknown_scope", words);
    }
    // Whoever finds the router's key can't also say that a TV is off.
    if kind == Kind::Service && body.scopes.len() > 1 {
        let words = "A key for the house does one thing. Make another one for the rest.";
        return refuse(400, "one_permission", words);
    }
    // Award rules come with the points for learning. Until then a key for those has none to name.
    let names_rules = body
        .award_rule_ids
        .as_ref()
        .is_some_and(|ids| !ids.is_empty());
    if names_rules || body.scopes.iter().any(|scope| scope == "learning:award") {
        let words = "A learning key needs an award rule, and there are none yet.";
        return refuse(400, "invalid_rules", words);
    }

    let named = body.child_ids.as_deref().unwrap_or_default();
    let bad = |words: &'static str| refused(400, "invalid_children", words);
    let children = match kind {
        Kind::Assistant if named.is_empty() => None,
        Kind::Assistant => {
            return Err(bad("An assistant acts for every child, as its adult does."));
        }
        _ if !body.all_children => Some(named),
        _ if named.is_empty() => None,
        _ => return Err(bad("Give either allChildren or childIds, not both.")),
    };
    for child in children.unwrap_or_default() {
        people::live_child(change, *child)
            .map_err(|_| bad("One of the children is not in this household."))?;
    }
    let (id, secret) = credentials::issue(
        change,
        &New {
            kind,
            adult: caller.adult.filter(|_| kind == Kind::Assistant),
            device: None,
            scopes: &body.scopes,
            children,
            name: body.name.trim(),
            lasts: None,
            public_key: None,
        },
    )?;
    let credential = key(change, id)?;
    created(&CreateCredentialAnswer { credential, secret })
}
