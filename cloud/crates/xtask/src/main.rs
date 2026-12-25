//! `cargo xtask gen` writes `crates/api/src/generated/` from `api/openapi.yaml`, the contract. With
//! `--check` it changes nothing and fails when the files aren't what the contract makes.
//!
//! It refuses whatever it doesn't know: an operation that doesn't say who may call it, a new `x-`
//! field, a limit it couldn't enforce. So nothing in the contract is left out without a word.
mod contract;
mod operations;
mod types;

use contract::{Contract, Fallible};
use std::io::Write;
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};

const HEAD: &str = "// Made by `cargo xtask gen` from api/openapi.yaml. Never edit it.\n\n";

fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let done = match words.as_slice() {
        ["gen"] => generate(false),
        ["gen", "--check"] => generate(true),
        _ => Err("usage: cargo xtask gen [--check]".into()),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("xtask: {why}");
            ExitCode::FAILURE
        }
    }
}

fn generate(only_check: bool) -> Fallible<()> {
    let cloud = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let contract = Contract::read(&cloud.join("../api/openapi.yaml"))?;
    for (name, code) in made_from(&contract)? {
        let file = cloud.join("crates/api/src/generated").join(name);
        let code = format!("{HEAD}{}", formatted(&code)?);
        if std::fs::read_to_string(&file).is_ok_and(|now| now == code) {
            continue;
        }
        if only_check {
            return Err(format!(
                "{name} isn't what the contract makes. Run `make gen` and commit it"
            ));
        }
        std::fs::write(&file, code).map_err(|error| format!("{name}: {error}"))?;
    }
    Ok(())
}

fn made_from(contract: &Contract) -> Fallible<[(&'static str, String); 2]> {
    let mut types = types::Types::new(contract);
    types.all_components()?;
    let operations = operations::write(contract, &mut types)?;
    Ok([("types.rs", types.write()), ("operations.rs", operations)])
}

fn formatted(code: &str) -> Fallible<String> {
    let told = |error: std::io::Error| format!("rustfmt: {error}");
    let mut rustfmt = Command::new("rustfmt")
        .args(["--edition", "2024"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(told)?;
    // It reads everything before it writes, so this can't wait on itself.
    if let Some(mut input) = rustfmt.stdin.take() {
        input.write_all(code.as_bytes()).map_err(told)?;
    }
    let done = rustfmt.wait_with_output().map_err(told)?;
    if !done.status.success() {
        return Err("rustfmt refused what was made".into());
    }
    String::from_utf8(done.stdout).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn made_after(change: impl Fn(&mut Value)) -> Result<(), String> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../api/openapi.yaml");
        let mut contract = Contract::read(&path).unwrap();
        let operation = "/paths/~1children~1{childId}/patch";
        change(contract.root.pointer_mut(operation).unwrap());
        made_from(&contract).map(|_| ())
    }

    fn set(name: &'static str, value: Value) -> impl Fn(&mut Value) {
        move |operation| {
            operation
                .as_object_mut()
                .unwrap()
                .insert(name.into(), value.clone());
        }
    }

    #[test]
    fn an_operation_must_say_who_may_call_it() {
        made_after(|_| ()).unwrap();
        for bad in [json!(null), json!([]), json!(["nobody"]), json!("adult")] {
            made_after(set("x-actors", bad)).unwrap_err();
        }
        let without = |operation: &mut Value| {
            operation.as_object_mut().unwrap().remove("x-actors");
        };
        let why = made_after(without).unwrap_err();
        assert!(why.contains("updateChild") && why.contains("x-actors"));

        // Allowed without the scopes it needs, open to everybody and yet a change, a misspelled rule.
        made_after(set("x-actors", json!(["display"]))).unwrap_err();
        made_after(set("x-actors", json!(["service"]))).unwrap_err();
        made_after(set("x-actors", json!(["public"]))).unwrap_err();
        made_after(set("x-actor", json!(["adult"]))).unwrap_err();
        made_after(set("x-child-param", json!("child"))).unwrap_err();
        made_after(|operation| {
            operation.as_object_mut().unwrap().remove("x-child-param");
        })
        .unwrap_err();
    }

    #[test]
    fn a_limit_it_does_not_know_stops_it() {
        let body = "/requestBody/content/application~1json/schema/properties/name";
        let why = made_after(|operation| {
            *operation.pointer_mut(body).unwrap() = json!({"type": "integer", "multipleOf": 5});
        });
        assert!(why.unwrap_err().contains("multipleOf"));
    }

    #[test]
    fn a_secret_is_never_recorded() {
        let answer = "/responses/200/content/application~1json/schema";
        let why = made_after(|operation| {
            *operation.pointer_mut(answer).unwrap() =
                json!({"type": "object", "properties": {"newToken": {"type": "string"}}});
        });
        assert!(why.unwrap_err().contains("newToken"));
    }
}
