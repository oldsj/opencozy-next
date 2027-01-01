//! The crate against `api/openapi.yaml` itself, read here once more and not by the generator.
#![allow(clippy::indexing_slicing, clippy::panic, clippy::unwrap_used)]
use api::access::{Caller, Kind, Refused};
use api::{Found, Operation, find, read};
use serde_json::{Value, json};

fn contract() -> Value {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../api/openapi.yaml");
    let contract = serde_saphyr::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    followed(&contract, &contract)
}

/// The same with a copy of what each `$ref` names in its place.
fn followed(contract: &Value, value: &Value) -> Value {
    match value {
        Value::Object(of) => match of.get("$ref").and_then(Value::as_str) {
            Some(to) => followed(contract, contract.pointer(&to[1..]).unwrap()),
            None => of
                .iter()
                .map(|(key, value)| (key.clone(), followed(contract, value)))
                .collect(),
        },
        Value::Array(all) => all.iter().map(|one| followed(contract, one)).collect(),
        value => value.clone(),
    }
}

/// Every operation as the contract has it, with an address that fits it.
fn operations(contract: &Value) -> Vec<(Value, Operation, api::Parameters)> {
    let mut all = Vec::new();
    for (path, item) in contract["paths"].as_object().unwrap() {
        for (method, operation) in item.as_object().unwrap() {
            if method == "parameters" {
                continue;
            }
            let part = |part: &str| match part {
                "{date}" => "2026-12-24".to_owned(),
                "{slot}" => "dinner".to_owned(),
                part if part.starts_with('{') => "00000000-0000-4000-8000-000000000001".to_owned(),
                part => part.to_owned(),
            };
            let address: Vec<String> = path.split('/').map(part).collect();
            let found = find(&method.to_uppercase(), &address.join("/"));
            let Found::Operation(found, parameters) = found else {
                panic!("{method} {path} isn't found");
            };
            assert_eq!(json!(found.rule().id), operation["operationId"]);
            all.push((operation.clone(), found, parameters));
        }
    }
    assert_eq!(all.len(), Operation::ALL.len());
    all
}

fn has(list: &Value, word: &str) -> bool {
    list.as_array()
        .is_some_and(|all| all.iter().any(|one| one == word))
}

#[test]
fn everybody_may_do_only_what_the_contract_says() {
    let kinds = [
        (Kind::Adult, "adult"),
        (Kind::Phone, "phone"),
        (Kind::Display, "display"),
        (Kind::Device, "device"),
        (Kind::DeviceWeb, "device-web"),
        (Kind::Service, "service"),
    ];
    for (says, operation, _) in operations(&contract()) {
        let rule = operation.rule();
        let public = has(&says["x-actors"], "public");
        let nobody = if public { Ok(()) } else { Err(Refused::SignIn) };
        assert_eq!(rule.allows(None), nobody, "{operation:?}");
        for (kind, name) in kinds {
            let needs = match kind {
                Kind::Service => &says["x-scopes"],
                Kind::Display => &says["x-display-scopes"],
                _ => &Value::Null,
            };
            let scopes: Vec<String> = serde_json::from_value(needs.clone()).unwrap_or_default();
            let ask = |scopes, signed_in_recently| {
                rule.allows(Some(Caller {
                    kind,
                    scopes,
                    signed_in_recently,
                }))
            };
            let expected = match public || has(&says["x-actors"], name) {
                true => Ok(()),
                false => Err(Refused::NotAllowed),
            };
            assert_eq!(ask(&scopes, true), expected, "{operation:?} by {name}");
            if public || expected.is_err() {
                continue;
            }
            if let Some((_, fewer)) = scopes.split_first() {
                assert_eq!(ask(fewer, true), Err(Refused::NotAllowed), "{operation:?}");
            }
            if says["x-recent-auth"] == true {
                assert_eq!(ask(&scopes, false), Err(Refused::SignInAgain));
            }
        }
    }
}

/// The example with one value changed, past each of the schema's limits in turn.
fn past_limits(schema: &Value, good: &Value) -> Vec<(String, Value)> {
    let mut bad = Vec::new();
    let mut add = |rule: &str, value: Value| bad.push((rule.to_owned(), value));
    if let Some(of) = schema["oneOf"].as_array() {
        return match of[1]["type"] == "null" {
            true if good.is_null() => bad,
            true => past_limits(&of[0], good),
            false => vec![("oneOf".into(), json!(true))],
        };
    }
    let limit = |name: &str| schema[name].as_i64();
    match good {
        Value::String(_) => {
            if let Some(most) = limit("maxLength") {
                add("maxLength", json!("a".repeat(most as usize + 1)));
            }
            if limit("minLength") > Some(0) {
                add("minLength", json!(""));
            }
            if ["pattern", "enum", "format"]
                .iter()
                .any(|it| schema[it].is_string() || schema[it].is_array())
            {
                add("pattern, enum or format", json!(" "));
            }
            add("type", json!(7));
        }
        Value::Number(_) => {
            if let Some(most) = limit("maximum") {
                add("maximum", json!(most + 1));
            }
            if let Some(least) = limit("minimum") {
                add("minimum", json!(least - 1));
            }
            add("type", json!("7"));
        }
        Value::Array(all) => {
            if limit("minItems") > Some(0) {
                add("minItems", json!([]));
            }
            if let Some(one) = all.first() {
                if let Some(most) = limit("maxItems") {
                    add("maxItems", json!(vec![one; most as usize + 1]));
                }
                if schema["uniqueItems"] == true {
                    add("uniqueItems", json!([one, one]));
                }
                for (rule, one) in past_limits(&schema["items"], one) {
                    add(&rule, json!([one]));
                }
            }
        }
        Value::Object(of) => {
            if schema["additionalProperties"] == false {
                let mut more = of.clone();
                more.insert("extra".into(), json!(1));
                add("additionalProperties", json!(more));
            }
            for name in schema["required"].as_array().into_iter().flatten() {
                let mut fewer = of.clone();
                fewer.remove(name.as_str().unwrap());
                add("required", json!(fewer));
            }
            for (name, value) in of {
                for (rule, value) in past_limits(&schema["properties"][name], value) {
                    let mut changed = of.clone();
                    changed.insert(name.clone(), value);
                    add(&format!("{name} {rule}"), json!(changed));
                }
            }
        }
        _ => {}
    }
    bad
}

#[test]
fn every_limit_of_every_body_counts() {
    let mut refused = 0;
    for (says, operation, parameters) in operations(&contract()) {
        let json = &says["requestBody"]["content"]["application/json"];
        if json.is_null() {
            continue;
        }
        // No operation has both a body and a query.
        let ask = |body: &Value| read(operation, &parameters, "", body.to_string().as_bytes());
        ask(&json["example"])
            .unwrap_or_else(|why| panic!("{operation:?} refuses its example: {why}"));
        for (rule, body) in past_limits(&json["schema"], &json["example"]) {
            assert!(ask(&body).is_err(), "{operation:?} takes {body} ({rule})");
            refused += 1;
        }
    }
    assert!(refused > 500, "only {refused}");
}

#[test]
fn a_query_has_limits_too() {
    let ask = |method, path, query| {
        let Found::Operation(operation, parameters) = find(method, path) else {
            panic!("{path}")
        };
        read(operation, &parameters, query, b"")
    };
    ask("GET", "/children", "").unwrap();
    ask("GET", "/children", "includeArchived=true&other=1").unwrap();
    ask("GET", "/children", "includeArchived=yes").unwrap_err();
    ask(
        "GET",
        "/children",
        "includeArchived=true&includeArchived=false",
    )
    .unwrap_err();
    ask("GET", "/calendar", "from=2026-12-24&to=2026-12-31").unwrap();
    ask("GET", "/calendar", "from=2026-12-24").unwrap_err();
    ask("GET", "/calendar", "from=2026-12-24&to=2026-12-32").unwrap_err();

    let meal = "/meals/2026-12-24/dinner";
    ask("DELETE", meal, "expectedVersion=1").unwrap();
    ask("DELETE", meal, "expectedVersion=0").unwrap_err();
    ask("DELETE", meal, "expectedVersion=2147483648").unwrap_err();
    ask("DELETE", "/meals/2026-12-24/brunch", "expectedVersion=1").unwrap_err();

    assert_eq!(find("GET", "/children/"), Found::Nothing);
    assert_eq!(find("GET", "/children/a/b/c"), Found::Nothing);
    assert_eq!(find("PUT", "/children"), Found::OtherMethod);
}

/// Each key of the house has one permission. Whoever finds one can do what it is for, ask whose it is,
/// and nothing else.
#[test]
fn a_house_key_can_do_nothing_else() {
    let keys: [(&str, &[Operation]); 6] = [
        (
            "tv:gate",
            &[Operation::TvAllowances, Operation::ReportTvAttempts],
        ),
        ("tv:report", &[Operation::ReportTvPower]),
        (
            "games:gate",
            &[Operation::GetGamesAllowances, Operation::GetWebFilter],
        ),
        ("home:report", &[Operation::ReportHomeTiles]),
        ("calendar:report", &[Operation::ReplaceHouseEvents]),
        (
            "backup:copy",
            &[Operation::GetHouseBackup, Operation::GetHouseTotals],
        ),
    ];
    for (scope, own) in keys {
        for operation in Operation::ALL {
            let rule = operation.rule();
            let harmless = [Operation::GetOwnCredential, Operation::GetStarted];
            // It tells what another operation would, and the household opens it only to who may ask that
            // (`household/line.rs`, tested in `test/line.test.mjs`).
            let line = [Operation::OpenHouseLine];
            let allowed = rule.is_public()
                || harmless.contains(operation)
                || line.contains(operation)
                || own.contains(operation);
            let expected = if allowed {
                Ok(())
            } else {
                Err(Refused::NotAllowed)
            };
            let asked = rule.allows(Some(Caller {
                kind: Kind::Service,
                scopes: &[scope.to_owned()],
                signed_in_recently: true,
            }));
            assert_eq!(asked, expected, "{operation:?} with {scope}");
        }
    }
}
