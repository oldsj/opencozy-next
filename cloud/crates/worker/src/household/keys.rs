//! Keys for the house's programs, each for one thing. A key is shown once and works until a parent removes it.
use super::{
    credentials::{self, Caller, New},
    learning, people,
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
    types::{CreateCredentialAnswer, CreateCredentialBody, Credential, ListCredentialsAnswer},
};
use serde_json::json;
use uuid::Uuid;

/// The keys are in `credential`. This runs after the steps of all others, because SQLite deletes there only
/// once every table exists that one of them refers to.
pub const STEPS: &[&str] = &["
    -- There were keys that let a program act as a parent. They are gone, and the Directory hears it with the next door.
    INSERT INTO door_change (door, open) SELECT door, 0 FROM credential WHERE kind = 'assistant';
    DELETE FROM credential WHERE kind = 'assistant';
"];

pub fn read(look: &Look, caller: &Caller, wanted: CredentialsRead) -> Result<Answer, Fault> {
    match wanted {
        CredentialsRead::ListCredentials => ok(&ListCredentialsAnswer {
            items: keys(look, None)?,
        }),
        CredentialsRead::GetOwnCredential => ok(&Credential {
            made_by: None, // a program needs no parent's name
            ..key(look, caller.id)?
        }),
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
            credentials::remove(change, &[Kind::Service], &key.id.to_string())?;
            nothing()
        }
    }
}

/// One of them or all, oldest first.
fn keys(look: &Look, only: Option<Uuid>) -> Result<Vec<Credential>, Fault> {
    look.rows(
        // `json_patch` leaves out what is null.
        "SELECT json_patch('{}', json_object('id', id, 'kind', kind, 'name', name, 'scopes', json(scopes),
            'allChildren', json(iif(children IS NULL, 'true', 'false')),
            'childIds', json(coalesce(children, '[]')), 'awardRuleIds',
            json((SELECT json_group_array(rule) FROM key_rule WHERE key_rule.credential = credential.id)),
            'madeBy', json((SELECT json_object('id', adult.id, 'name', adult.name) FROM adult WHERE adult.id = maker)),
            'createdAt', strftime('%FT%TZ', created, 'unixepoch'))) AS json
         FROM credential WHERE kind = 'service' AND id = coalesce(?1->>'only', id)
         ORDER BY created, rowid",
        json!({"only": only}),
    )
}

fn key(look: &Look, id: Uuid) -> Result<Credential, Fault> {
    keys(look, Some(id))?.pop().ok_or_else(not_found)
}

fn create(change: &Change, caller: &Caller, body: &CreateCredentialBody) -> Result<Answer, Fault> {
    let known = |scope: &String| {
        let mut rules = Operation::ALL.iter().map(|operation| operation.rule());
        rules.any(|rule| {
            rule.actors.contains(&Kind::Service) && rule.scopes.contains(&scope.as_str())
        })
    };
    if !body.scopes.iter().all(known) {
        let words = "This kind of key can't have that permission.";
        return refuse(400, "unknown_scope", words);
    }
    // Whoever finds the router's key can't also say that a TV is off.
    if body.scopes.len() > 1 {
        let words = "A key for the house does one thing. Make another one for the rest.";
        return refuse(400, "one_permission", words);
    }
    let rules = body.award_rule_ids.as_deref().unwrap_or_default();
    let learning = body.scopes.iter().any(|scope| scope == "learning:award");
    let nobody = !body.all_children && body.child_ids.as_ref().is_none_or(Vec::is_empty);
    if learning == rules.is_empty() || learning && nobody {
        let words = if learning {
            "A key for learning needs at least one child and one award rule."
        } else {
            "Award rules are only for a key for learning."
        };
        return refuse(400, "invalid_rules", words);
    }
    for rule in rules {
        if !learning::is_live(change, *rule)? {
            let words = "One of the award rules is archived or not in this household.";
            return refuse(400, "invalid_rules", words);
        }
    }

    let named = body.child_ids.as_deref().unwrap_or_default();
    let bad = |words: &'static str| refused(400, "invalid_children", words);
    let children = match body.all_children {
        false => Some(named),
        true if named.is_empty() => None,
        true => return Err(bad("Give either allChildren or childIds, not both.")),
    };
    if children.is_some() && body.scopes.iter().any(|scope| scope == "backup:copy") {
        return Err(bad(
            "A key for the backup is for all children, because all of them are in it.",
        ));
    }
    for child in children.unwrap_or_default() {
        people::live_child(change, *child)
            .map_err(|_| bad("One of the children is not in this household."))?;
    }
    let (id, secret) = credentials::issue(
        change,
        &New {
            kind: Kind::Service,
            adult: None,
            maker: caller.adult,
            device: None,
            scopes: &body.scopes,
            children,
            name: body.name.trim(),
            lasts: None,
            public_key: None,
        },
    )?;
    learning::give_rules(change, id, rules)?;
    let credential = key(change, id)?;
    created(&CreateCredentialAnswer { credential, secret })
}
