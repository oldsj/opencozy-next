//! Keys for programs: the house's, each for one thing, and those of assistants, which act for a
//! parent. A key is shown once and works until a parent removes it.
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
            let kinds = [Kind::Service, Kind::Assistant];
            credentials::remove(change, &kinds, &key.id.to_string())?;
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
    let children = match kind {
        Kind::Assistant if named.is_empty() => None,
        Kind::Assistant => {
            return Err(bad("An assistant acts for every child, as its adult does."));
        }
        _ if !body.all_children => Some(named),
        _ if named.is_empty() => None,
        _ => return Err(bad("Give either allChildren or childIds, not both.")),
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
            kind,
            adult: caller.adult.filter(|_| kind == Kind::Assistant),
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
