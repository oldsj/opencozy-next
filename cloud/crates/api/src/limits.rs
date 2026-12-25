//! The checks that the generated types run whenever they are read from JSON.
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt;

/// Why a request doesn't match the contract, in words for whoever sent it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invalid(pub String);

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}

pub(crate) fn wrong<T>(name: &str, rule: impl fmt::Display) -> Result<T, Invalid> {
    Err(Invalid(format!("{name}: {rule}")))
}

/// A type whose values have limits of their own.
pub trait Limits {
    fn check(&self) -> Result<(), Invalid>;
}

/// `#[serde(remote = "Self")]` makes the reading and writing as plain functions of the type. This puts
/// the check between them and everybody else, so nothing reads the type without it.
macro_rules! limited {
    ($name:ident) => {
        impl Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, to: S) -> Result<S::Ok, S::Error> {
                Self::serialize(self, to)
            }
        }
        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
                let it = Self::deserialize(from)?;
                it.check().map_err(serde::de::Error::custom)?;
                Ok(it)
            }
        }
    };
}
pub(crate) use limited;

/// For a field that may be left out, but isn't null when it is there.
pub(crate) fn there<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    from: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(from).map(Some)
}

/// For a field that may be null, but has to be there.
pub(crate) fn or_null<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    from: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(from)
}

pub(crate) fn whole(name: &str, it: &i64, least: i64, most: i64) -> Result<(), Invalid> {
    if *it < least {
        return wrong(name, format_args!("at least {least}"));
    }
    if *it > most {
        return wrong(name, format_args!("at most {most}"));
    }
    Ok(())
}

pub(crate) fn length(name: &str, it: &str, least: usize, most: usize) -> Result<(), Invalid> {
    let letters = it.chars().count();
    if letters < least {
        return wrong(name, format_args!("at least {least} characters"));
    }
    if letters > most {
        return wrong(name, format_args!("at most {most} characters"));
    }
    Ok(())
}

pub(crate) fn count<T>(name: &str, it: &[T], least: usize, most: usize) -> Result<(), Invalid> {
    if it.len() < least {
        return wrong(name, format_args!("at least {least} of them"));
    }
    if it.len() > most {
        return wrong(name, format_args!("at most {most} of them"));
    }
    Ok(())
}

/// The lists that need this are short.
pub(crate) fn unique<T: PartialEq>(name: &str, it: &[T]) -> Result<(), Invalid> {
    let twice = |(n, one): (usize, &T)| it.iter().take(n).any(|other| other == one);
    match it.iter().enumerate().any(twice) {
        true => wrong(name, "each only once"),
        false => Ok(()),
    }
}

pub(crate) fn pattern(name: &str, it: &str, pattern: &'static str) -> Result<(), Invalid> {
    thread_local! {
        static KNOWN: std::cell::RefCell<BTreeMap<&'static str, regex_lite::Regex>> = const { std::cell::RefCell::new(BTreeMap::new()) };
    }
    let fits = KNOWN.with_borrow_mut(|known| {
        if !known.contains_key(pattern) {
            known.insert(pattern, regex_lite::Regex::new(pattern).ok()?);
        }
        Some(known.get(pattern)?.is_match(it))
    });
    match fits {
        Some(true) => Ok(()),
        _ => wrong(name, format_args!("it has to match {pattern}")),
    }
}

pub(crate) fn exactly(name: &str, it: &str, word: &str) -> Result<(), Invalid> {
    match it == word {
        true => Ok(()),
        false => wrong(name, format_args!("only {word}")),
    }
}

pub(crate) enum Kind {
    Text(usize),
    Whole,
}

pub(crate) fn either(name: &str, it: &Value, kinds: &[Kind]) -> Result<(), Invalid> {
    let fits = |kind: &Kind| match (kind, it) {
        (Kind::Text(most), Value::String(text)) => text.chars().count() <= *most,
        (Kind::Whole, Value::Number(number)) => number.is_i64(),
        _ => false,
    };
    match kinds.iter().any(fits) {
        true => Ok(()),
        false => wrong(name, "not one of the kinds it can be"),
    }
}

/// How many fields are there: those that have to be, and those that may.
pub(crate) fn enough(required: usize, optional: &[bool], least: usize) -> Result<(), Invalid> {
    match required + optional.iter().filter(|there| **there).count() >= least {
        true => Ok(()),
        false => Err(Invalid(format!("at least {least} fields"))),
    }
}
