//! From an address to an operation, and from text to what the operation is asked with.
use crate::Operation;
use crate::limits::{Invalid, wrong};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

/// The values of a path's parameters, still as text.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Parameters(Vec<(&'static str, String)>);

impl Parameters {
    pub(crate) fn read<T: DeserializeOwned>(&self, name: &'static str) -> Result<T, Invalid> {
        let text = self.0.iter().find(|(known, _)| *known == name);
        let text = text.map(|(_, text)| Value::String(text.clone()));
        serde_json::from_value(text.unwrap_or_default()).or_else(|error| wrong(name, error))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Found {
    Operation(Operation, Parameters),
    /// The address exists, but not for this method.
    OtherMethod,
    Nothing,
}

/// The operation at this address: the path after `/api`, as sent and without the query.
pub fn find(method: &str, path: &str) -> Found {
    let mut found = Found::Nothing;
    for &operation in Operation::ALL {
        let rule = operation.rule();
        if let Some(parameters) = fits(rule.path, path) {
            if rule.method == method {
                return Found::Operation(operation, parameters);
            }
            found = Found::OtherMethod;
        }
    }
    found
}

fn fits(template: &'static str, path: &str) -> Option<Parameters> {
    let mut parameters = Vec::new();
    let mut parts = path.split('/');
    for known in template.split('/') {
        let part = parts.next()?;
        match known.strip_prefix('{').and_then(|it| it.strip_suffix('}')) {
            Some(name) if !part.is_empty() => parameters.push((name, part.to_owned())),
            _ if known == part => {}
            _ => return None,
        }
    }
    parts.next().is_none().then_some(Parameters(parameters))
}

/// How a query's parameter is written.
#[derive(Clone, Copy)]
pub(crate) enum Written {
    Flag,
    Whole,
    Text,
}

/// Reads the parameters that the operation knows. As everywhere, others are ignored; one that comes
/// twice is refused, because two readers could disagree on which one counts.
pub(crate) fn from_query<T: DeserializeOwned>(
    query: &str,
    known: &[(&'static str, Written)],
) -> Result<T, Invalid> {
    let mut read = Map::new();
    for (name, text) in form_urlencoded::parse(query.as_bytes()) {
        let Some((name, written)) = known.iter().find(|(known, _)| *known == name) else {
            continue;
        };
        let value = match written {
            Written::Text => Value::String(text.into_owned()),
            Written::Flag => match &*text {
                "true" => Value::Bool(true),
                "false" => Value::Bool(false),
                _ => return wrong(name, "true or false"),
            },
            Written::Whole => match text.parse::<i64>() {
                Ok(number) => number.into(),
                Err(_) => return wrong(name, "a whole number"),
            },
        };
        if read.insert((*name).to_owned(), value).is_some() {
            return wrong(name, "only once");
        }
    }
    serde_json::from_value(Value::Object(read)).map_err(told)
}

pub(crate) fn from_body<T: DeserializeOwned>(body: &[u8]) -> Result<T, Invalid> {
    serde_json::from_slice(body).map_err(told)
}

pub(crate) fn from_body_if_any<T: DeserializeOwned>(body: &[u8]) -> Result<Option<T>, Invalid> {
    match body.is_empty() {
        true => Ok(None),
        false => from_body(body).map(Some),
    }
}

fn told(error: serde_json::Error) -> Invalid {
    Invalid(error.to_string())
}
