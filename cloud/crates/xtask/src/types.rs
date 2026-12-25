//! The contract's schemas as Rust types. A type checks its limits whenever it is read from JSON, so
//! there is no way to get one that breaks them from outside.
use crate::contract::{Contract, Fallible, comment, list_of_text, map, only, pascal, snake, text};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::fmt::Write;

/// What a schema becomes.
#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    Text(Text),
    Id,
    Day,
    Time,
    Flag,
    Whole {
        least: Option<i64>,
        most: Option<i64>,
    },
    /// A type of its own: an object, or a choice of words.
    Named(String),
    List {
        of: Box<Shape>,
        least: u64,
        most: Option<u64>,
        unique: bool,
    },
    /// An object that may hold anything.
    Open,
    /// One of a few plain kinds.
    Either(Vec<Shape>),
    OrNull(Box<Shape>),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Text {
    least: Option<u64>,
    most: Option<u64>,
    pattern: Option<String>,
    exactly: Option<String>,
}

impl Shape {
    pub fn rust(&self) -> String {
        match self {
            Self::Text(_) => "String".into(),
            Self::Id => "Uuid".into(),
            Self::Day => "Date".into(),
            Self::Time => "Timestamp".into(),
            Self::Flag => "bool".into(),
            Self::Whole { .. } => "i64".into(),
            Self::Named(name) => name.clone(),
            Self::List { of, .. } => format!("Vec<{}>", of.rust()),
            Self::Open => "Map<String, Value>".into(),
            Self::Either(_) => "Value".into(),
            Self::OrNull(of) => format!("Option<{}>", of.rust()),
        }
    }

    /// The code that checks the limits of what `it` refers to. Empty when it has none. A type of
    /// its own has checked itself.
    pub fn checks(&self, name: &str, it: &str) -> String {
        let mut code = String::new();
        match self {
            Self::Text(text) => {
                if text.least.is_some() || text.most.is_some() {
                    let (least, most) = (text.least.unwrap_or(0), most(text.most));
                    code += &format!("length({name:?}, {it}, {least}, {most})?;\n");
                }
                if let Some(pattern) = &text.pattern {
                    code += &format!("pattern({name:?}, {it}, {pattern:?})?;\n");
                }
                if let Some(word) = &text.exactly {
                    code += &format!("exactly({name:?}, {it}, {word:?})?;\n");
                }
            }
            Self::Whole { least, most } if least.is_some() || most.is_some() => {
                let least = least.map_or("i64::MIN".into(), |least| least.to_string());
                let most = most.map_or("i64::MAX".into(), |most| most.to_string());
                code = format!("whole({name:?}, {it}, {least}, {most})?;\n");
            }
            Self::List {
                of,
                least,
                most: limit,
                unique,
            } => {
                if *least > 0 || limit.is_some() {
                    code += &format!("count({name:?}, {it}, {least}, {})?;\n", most(*limit));
                }
                if *unique {
                    code += &format!("unique({name:?}, {it})?;\n");
                }
                let each = of.checks(name, "one");
                if !each.is_empty() {
                    code += &format!("for one in {it} {{ {each} }}\n");
                }
            }
            Self::Either(kinds) => {
                let kinds: Vec<String> = kinds
                    .iter()
                    .map(|kind| match kind {
                        Self::Text(text) => format!("Kind::Text({})", most(text.most)),
                        _ => "Kind::Whole".into(),
                    })
                    .collect();
                code = format!("either({name:?}, {it}, &[{}])?;\n", kinds.join(", "));
            }
            Self::OrNull(of) => {
                let (mut of, mut pattern) = (of, "Some(one)".to_owned());
                while let Self::OrNull(deeper) = &**of {
                    (of, pattern) = (deeper, format!("Some({pattern})"));
                }
                let inside = of.checks(name, "one");
                if !inside.is_empty() {
                    code = format!("if let {pattern} = {it} {{ {inside} }}\n");
                }
            }
            _ => {}
        }
        code
    }
}

fn most(limit: Option<u64>) -> String {
    limit.map_or("usize::MAX".into(), |most| most.to_string())
}

pub struct Types<'a> {
    contract: &'a Contract,
    /// Each type's schema and code, by name.
    made: BTreeMap<String, (Value, String)>,
}

impl<'a> Types<'a> {
    pub fn new(contract: &'a Contract) -> Self {
        let made = BTreeMap::new();
        Self { contract, made }
    }

    pub fn all_components(&mut self) -> Fallible<()> {
        for (name, schema) in self.contract.components()? {
            self.shape(schema, name)?;
        }
        Ok(())
    }

    pub fn write(&self) -> String {
        let mut all = String::from(
            "use crate::limits::*;\nuse jiff::{Timestamp, civil::Date};\nuse serde::{Deserialize, Serialize};\nuse serde_json::{Map, Value};\nuse uuid::Uuid;\n\n",
        );
        all.extend(self.made.values().map(|(_, code)| code.as_str()));
        all
    }

    /// What this schema becomes. `name` is for a type of its own, if it needs one.
    pub fn shape(&mut self, schema: &Value, name: &str) -> Fallible<Shape> {
        self.make(schema, name)
            .map_err(|why| match why.contains(':') {
                true => why, // it already says where
                false => format!("{name}: {why}"),
            })
    }

    fn make(&mut self, schema: &Value, name: &str) -> Fallible<Shape> {
        let of = map(schema)?;
        if let Some(to) = of.get("$ref").and_then(Value::as_str) {
            only(of, &["$ref", "description"])?;
            let name = to.strip_prefix("#/components/schemas/").ok_or("$ref")?;
            return self.shape(self.contract.follow(schema)?, name);
        }
        if let Some(all) = of.get("oneOf").and_then(Value::as_array) {
            only(of, &["oneOf", "description"])?;
            return self.one_of(all, name);
        }
        if let Some(all) = of.get("allOf").and_then(Value::as_array) {
            only(of, &["allOf", "description"])?;
            let merged = self.merged(all)?;
            return self.object(&merged, name);
        }
        if let Some(kinds) = of.get("type").and_then(Value::as_array) {
            let kind = kinds.iter().find(|kind| *kind != "null");
            if kinds.len() != 2 || !kinds.contains(&json!("null")) {
                return Err("only one type, or that and null".into());
            }
            let mut without = of.clone();
            without.insert("type".into(), json!(kind));
            if let Some(words) = without.get_mut("enum").and_then(Value::as_array_mut) {
                words.retain(|word| !word.is_null());
            }
            let inside = self.make(&Value::Object(without), name)?;
            return Ok(Shape::OrNull(Box::new(inside)));
        }
        let whole = |key: &str| match of.get(key) {
            None => Ok(None),
            Some(limit) => limit
                .as_u64()
                .map(Some)
                .ok_or_else(|| format!("{key} isn't a size")),
        };
        let known = ["type", "description", "examples", "example", "default"];
        let only = |more: &[&str]| only(of, &[&known, more].concat());
        match text(of, "type")? {
            "object" if !of.contains_key("properties") => {
                only(&["additionalProperties"])?;
                match of.get("additionalProperties") {
                    Some(Value::Bool(false)) => self.object(of, name),
                    None | Some(Value::Bool(true)) => Ok(Shape::Open),
                    _ => Err("additionalProperties is only true or false".into()),
                }
            }
            "object" => self.object(of, name),
            "array" => {
                only(&["items", "minItems", "maxItems", "uniqueItems"])?;
                let item = of.get("items").ok_or("items is missing")?;
                Ok(Shape::List {
                    of: Box::new(self.shape(item, &format!("{name}Item"))?),
                    least: whole("minItems")?.unwrap_or(0),
                    most: whole("maxItems")?,
                    unique: of.get("uniqueItems") == Some(&json!(true)),
                })
            }
            "string" if of.contains_key("enum") => {
                only(&["enum"])?;
                self.choice(of, name)
            }
            "string" => {
                only(&["minLength", "maxLength", "pattern", "format", "const"])?;
                let word = |key: &str| of.get(key).and_then(Value::as_str).map(str::to_owned);
                let text = Text {
                    least: whole("minLength")?,
                    most: whole("maxLength")?,
                    pattern: word("pattern"),
                    exactly: word("const"),
                };
                let plain = text == Text::default();
                match word("format").as_deref() {
                    None => Ok(Shape::Text(text)),
                    Some("uuid") if plain => Ok(Shape::Id),
                    Some("date") if plain => Ok(Shape::Day),
                    Some("date-time") if plain => Ok(Shape::Time),
                    Some(format) => Err(format!("the generator doesn't know the format {format}")),
                }
            }
            "integer" => {
                only(&["minimum", "maximum", "format"])?;
                if of.get("format").is_some_and(|format| format != "int64") {
                    return Err("an integer's format is only int64".into());
                }
                let limit = |key: &str| match of.get(key) {
                    None => Ok(None),
                    Some(limit) => limit.as_i64().map(Some).ok_or(format!("{key} isn't whole")),
                };
                let (least, most) = (limit("minimum")?, limit("maximum")?);
                Ok(Shape::Whole { least, most })
            }
            "boolean" => only(&[]).map(|()| Shape::Flag),
            kind => Err(format!("the generator doesn't know the type {kind}")),
        }
    }

    /// Something or null, or one of a few plain kinds.
    fn one_of(&mut self, all: &[Value], name: &str) -> Fallible<Shape> {
        let null = json!({"type": "null"});
        if let [one, other] = all
            && (*other == null || *one == null)
        {
            let one = if *one == null { other } else { one };
            return Ok(Shape::OrNull(Box::new(self.shape(one, name)?)));
        }
        let kinds: Vec<Shape> = all
            .iter()
            .map(|one| self.shape(one, name))
            .collect::<Fallible<_>>()?;
        let plain = |kind: &Shape| match kind {
            Shape::Text(text) => {
                *text
                    == Text {
                        most: text.most,
                        ..Text::default()
                    }
            }
            Shape::Whole {
                least: None,
                most: None,
            } => true,
            _ => false,
        };
        match kinds.iter().all(plain) {
            true => Ok(Shape::Either(kinds)),
            false => Err("oneOf is only something or null, or plain text or a number".into()),
        }
    }

    /// One object with everything that these have.
    fn merged(&self, all: &[Value]) -> Fallible<Map<String, Value>> {
        let (mut properties, mut required) = (Map::new(), Vec::new());
        for one in all {
            let of = map(self.contract.follow(one)?)?;
            only(of, &["type", "description", "properties", "required"])?;
            properties.extend(map(of.get("properties").ok_or("properties")?)?.clone());
            let more = of.get("required").and_then(Value::as_array);
            required.extend(more.cloned().unwrap_or_default());
        }
        let made = json!({"type": "object", "properties": properties, "required": required});
        map(&made).cloned()
    }

    fn choice(&mut self, of: &Map<String, Value>, name: &str) -> Fallible<Shape> {
        let words = list_of_text(of.get("enum").ok_or("enum")?)?;
        let default = of.get("default").and_then(Value::as_str);
        let mut code = comment(of.get("description"));
        code += "#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize";
        code += if default.is_some() {
            ", Default)]\n"
        } else {
            ")]\n"
        };
        let _ = writeln!(code, "pub enum {name} {{");
        for word in &words {
            if default == Some(word) {
                code += "#[default]\n";
            }
            let _ = writeln!(code, "#[serde(rename = {word:?})]\n{},", pascal(word));
        }
        code += "}\n\n";
        self.keep(name, of, code)
    }

    fn object(&mut self, of: &Map<String, Value>, name: &str) -> Fallible<Shape> {
        let known = [
            "type",
            "description",
            "properties",
            "required",
            "additionalProperties",
            "minProperties",
        ];
        only(of, &known)?;
        let none = Map::new();
        let properties = of.get("properties").map_or(Ok(&none), map)?;
        let required = of.get("required").map_or(Ok(Vec::new()), list_of_text)?;
        if let Some(ghost) = required.iter().find(|one| !properties.contains_key(*one)) {
            return Err(format!("{ghost} is required and doesn't exist"));
        }

        let (mut fields, mut checks, mut optional) = (String::new(), String::new(), Vec::new());
        for (property, schema) in properties {
            let shape = self.shape(schema, &format!("{name}{}", pascal(property)))?;
            let default = schema.get("default");
            let is_required = required.contains(property);
            let field = snake(property);
            let mut settings = Vec::new();
            if field != *property {
                settings.push(format!("rename = {property:?}"));
            }
            let mut kind = shape.rust();
            let mut check = shape.checks(property, &format!("&self.{field}"));
            match (is_required, default) {
                // Null has to be said; serde alone would take a missing field for it.
                (true, None) if matches!(shape, Shape::OrNull(_)) => {
                    settings.push("deserialize_with = \"or_null\"".into());
                }
                (true, None) => {}
                (true, Some(_)) => return Err(format!("{property} is required and has a default")),
                (false, Some(default)) => {
                    let of_rust = matches!(shape, Shape::Flag) && default == &json!(false);
                    if !of_rust && !matches!(shape, Shape::Named(_)) {
                        return Err(format!(
                            "the generator can't make the default of {property}"
                        ));
                    }
                    settings.push("default".into());
                }
                (false, None) => {
                    settings.push("default".into());
                    // Not there is one thing, null another.
                    settings.push("deserialize_with = \"there\"".into());
                    settings.push("skip_serializing_if = \"Option::is_none\"".into());
                    kind = format!("Option<{kind}>");
                    check =
                        Shape::OrNull(Box::new(shape)).checks(property, &format!("&self.{field}"));
                    optional.push(format!("self.{field}.is_some()"));
                }
            }
            checks += &check;
            fields += &comment(schema.get("description"));
            if !settings.is_empty() {
                let _ = writeln!(fields, "#[serde({})]", settings.join(", "));
            }
            let _ = writeln!(fields, "pub {field}: {kind},");
        }
        if let Some(least) = of.get("minProperties").and_then(Value::as_u64) {
            let _ = writeln!(
                checks,
                "enough({}, &[{}], {least})?;",
                required.len(),
                optional.join(", ")
            );
        }

        let mut settings = Vec::new();
        if !checks.is_empty() {
            settings.push("remote = \"Self\"");
        }
        match of.get("additionalProperties") {
            None => {}
            Some(Value::Bool(false)) => settings.push("deny_unknown_fields"),
            _ => return Err("an object with properties can't take any others".into()),
        }
        let mut code = comment(of.get("description"));
        code += "#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]\n";
        if !settings.is_empty() {
            let _ = writeln!(code, "#[serde({})]", settings.join(", "));
        }
        let _ = writeln!(code, "pub struct {name} {{\n{fields}}}\n");
        if !checks.is_empty() {
            let _ = writeln!(
                code,
                "limited!({name});\nimpl Limits for {name} {{ fn check(&self) -> Result<(), Invalid> {{\n{checks}Ok(())\n}} }}\n"
            );
        }
        self.keep(name, of, code)
    }

    fn keep(&mut self, name: &str, of: &Map<String, Value>, code: String) -> Fallible<Shape> {
        let schema = Value::Object(of.clone());
        if let Some((other, _)) = self.made.get(name)
            && *other != schema
        {
            return Err("two different schemas would get this name".into());
        }
        self.made.insert(name.into(), (schema, code));
        Ok(Shape::Named(name.into()))
    }
}
