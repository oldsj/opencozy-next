//! Reading the contract, and what every part of the generator needs from it.
use serde_json::{Map, Value};
use std::path::Path;

/// The reason why the contract can't be used, for whoever changed it.
pub type Fallible<T> = Result<T, String>;

pub struct Contract {
    pub root: Value,
}

impl Contract {
    pub fn read(file: &Path) -> Fallible<Self> {
        let told = |why: String| format!("{}: {why}", file.display());
        let text = std::fs::read_to_string(file).map_err(|error| told(error.to_string()))?;
        let root = serde_saphyr::from_str(&text).map_err(|error| told(error.to_string()))?;
        Ok(Self { root })
    }

    /// The thing itself, or the one that its `$ref` names.
    pub fn follow<'a>(&'a self, value: &'a Value) -> Fallible<&'a Value> {
        match value.get("$ref").and_then(Value::as_str) {
            None => Ok(value),
            Some(to) => {
                let found = to.strip_prefix('#').and_then(|to| self.root.pointer(to));
                self.follow(found.ok_or_else(|| format!("{to} doesn't exist"))?)
            }
        }
    }

    pub fn components(&self) -> Fallible<&Map<String, Value>> {
        map(self
            .root
            .pointer("/components/schemas")
            .ok_or("no schemas")?)
    }
}

pub fn map(value: &Value) -> Fallible<&Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| format!("not an object: {value}"))
}

pub fn text<'a>(of: &'a Map<String, Value>, name: &str) -> Fallible<&'a str> {
    of.get(name)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{name} is missing"))
}

/// Refuses every key that isn't in the list, so that nothing is left out without a word.
pub fn only(of: &Map<String, Value>, known: &[&str]) -> Fallible<()> {
    match of.keys().find(|key| !known.contains(&key.as_str())) {
        None => Ok(()),
        Some(key) => Err(format!("the generator doesn't know `{key}`")),
    }
}

pub fn list_of_text(value: &Value) -> Fallible<Vec<String>> {
    let words = value.as_array().and_then(|all| {
        all.iter()
            .map(|one| one.as_str().map(str::to_owned))
            .collect()
    });
    words.ok_or_else(|| format!("not a list of words: {value}"))
}

/// `tv-prompt`, `tvPrompt` and `30min` become `TvPrompt` and `Min30`.
pub fn pascal(name: &str) -> String {
    let digits = name.chars().take_while(char::is_ascii_digit).count();
    let (digits, rest) = name.split_at(digits);
    let mut made = String::new();
    let mut starts = true;
    for letter in rest.chars() {
        if !letter.is_ascii_alphanumeric() {
            starts = true;
        } else if starts {
            made.push(letter.to_ascii_uppercase());
            starts = false;
        } else {
            made.push(letter);
        }
    }
    made + digits
}

/// `childId` becomes `child_id`.
pub fn snake(name: &str) -> String {
    let mut made = String::new();
    for letter in name.chars() {
        if letter.is_ascii_uppercase() {
            made.push('_');
        }
        made.push(match letter {
            '-' => '_',
            letter => letter.to_ascii_lowercase(),
        });
    }
    match made.as_str() {
        "type" | "for" | "in" | "use" | "where" | "match" | "ref" | "move" | "loop" => {
            format!("r#{made}")
        }
        _ => made,
    }
}

/// A `///` comment, if there is something to say.
pub fn comment(words: Option<&Value>) -> String {
    let words = words.and_then(Value::as_str).unwrap_or_default();
    words
        .trim()
        .lines()
        .map(|line| format!("/// {}\n", line.trim()))
        .collect()
}
