//! The contract's operations: where each one is, who may call it, and what it is asked with.
use crate::contract::{Contract, Fallible, list_of_text, map, only, pascal, snake, text};
use crate::types::{Shape, Types};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::fmt::Write;

const METHODS: [&str; 5] = ["get", "post", "put", "patch", "delete"];

/// Everybody who can call; `api::access::Kind` has the same names.
const KINDS: [&str; 7] = [
    "adult",
    "phone",
    "display",
    "device",
    "device-web",
    "service",
    "assistant",
];

/// What an operation's body may weigh when it doesn't say, and the most that it can say.
const BODY: u64 = 64 << 10;
const LARGEST_BODY: u64 = 1 << 20;

/// Answers that aren't JSON have no type of ours: the handler writes them.
const NOT_JSON: [&str; 2] = ["application/octet-stream", "text/plain"];

struct Operation {
    id: String,
    tag: String,
    rule: String,
    /// The variant with its fields.
    asked: String,
    /// The code that reads those fields.
    read: String,
    changes: bool,
}

pub fn write(contract: &Contract, types: &mut Types) -> Fallible<String> {
    let mut all = Vec::new();
    // In this order a fixed word comes before `{anything}`, so the first path that fits is the one.
    let paths: BTreeMap<_, _> = map(contract.root.get("paths").ok_or("no paths")?)?
        .iter()
        .collect();
    for (path, item) in paths {
        let item = map(item)?;
        only(item, &[&METHODS[..], &["parameters"]].concat())?;
        for method in METHODS {
            if let Some(operation) = item.get(method) {
                let operation = map(operation)?;
                let id = text(operation, "operationId")?;
                let made = one(contract, types, path, method, item, operation);
                all.push(made.map_err(|why| format!("{id}: {why}"))?);
            }
        }
    }
    Ok(file(&all))
}

fn one(
    contract: &Contract,
    types: &mut Types,
    path: &str,
    method: &str,
    item: &Map<String, Value>,
    operation: &Map<String, Value>,
) -> Fallible<Operation> {
    only(
        operation,
        &[
            "operationId",
            "summary",
            "description",
            "tags",
            "parameters",
            "requestBody",
            "responses",
            "x-actors",
            "x-scopes",
            "x-display-scopes",
            "x-child-param",
            "x-recent-auth",
            "x-command",
            "x-record-response",
            "x-body-limit",
        ],
    )?;
    let id = pascal(text(operation, "operationId")?);
    let tags = list_of_text(operation.get("tags").ok_or("tags is missing")?)?;
    let [tag] = tags.as_slice() else {
        return Err("it needs exactly one tag".into());
    };

    let (mut fields, mut read) = (String::new(), String::new());
    let (mut in_path, mut has_key) = (Vec::new(), false);
    let (mut query, mut query_required, mut query_kinds) = (Map::new(), Vec::new(), String::new());
    let parameters = [item.get("parameters"), operation.get("parameters")];
    for parameter in parameters.into_iter().flatten() {
        for parameter in parameter.as_array().ok_or("parameters isn't a list")? {
            let parameter = map(contract.follow(parameter)?)?;
            only(
                parameter,
                &["name", "in", "required", "description", "schema", "example"],
            )?;
            let name = text(parameter, "name")?;
            let required = parameter.get("required") == Some(&json!(true));
            let schema = parameter.get("schema").ok_or("schema is missing")?;
            match text(parameter, "in")? {
                "path" => {
                    let shape = types.shape(schema, &format!("{id}{}", pascal(name)))?;
                    let (field, kind) = (snake(name), shape.rust());
                    if !matches!(shape, Shape::Id | Shape::Day | Shape::Named(_)) {
                        return Err(format!("{name} is in the path and can have any text"));
                    }
                    let _ = write!(fields, "{field}: {kind}, ");
                    let _ = write!(read, "{field}: parameters.read({name:?})?, ");
                    in_path.push(name.to_owned());
                }
                "query" => {
                    let kind = match types.shape(schema, &format!("{id}{}", pascal(name)))? {
                        Shape::Flag => "Flag",
                        Shape::Whole { .. } => "Whole",
                        Shape::Text(_) | Shape::Id | Shape::Day | Shape::Named(_) => "Text",
                        _ => return Err(format!("the generator can't read {name} from a query")),
                    };
                    let _ = write!(query_kinds, "({name:?}, Written::{kind}), ");
                    let mut schema = schema.clone();
                    if let Some(words) = parameter.get("description") {
                        let schema = schema.as_object_mut().ok_or("schema")?;
                        schema.insert("description".into(), words.clone());
                    }
                    query.insert(name.into(), schema);
                    if required {
                        query_required.push(name);
                    }
                }
                "header" if name == "Idempotency-Key" && required => has_key = true,
                // Whoever needs a cookie reads it where all of them are read.
                "cookie" if !required => {}
                place => return Err(format!("the generator doesn't know {name} in {place}")),
            }
        }
    }
    let named = path
        .split('/')
        .filter_map(|part| part.strip_prefix('{')?.strip_suffix('}'));
    if !named.clone().eq(in_path.iter().map(String::as_str)) {
        return Err("the path and its parameters differ, or have another order".into());
    }
    if !query.is_empty() {
        let name = format!("{id}Query");
        let schema = json!({"type": "object", "properties": query, "required": query_required});
        types.shape(&schema, &name)?;
        let _ = write!(fields, "query: {name}, ");
        let _ = write!(read, "query: from_query(query, &[{query_kinds}])?, ");
    }
    if let Some(body) = operation.get("requestBody") {
        let body = map(contract.follow(body)?)?;
        only(body, &["required", "content", "description"])?;
        let shape = types.shape(json_schema(body)?, &format!("{id}Body"))?;
        if !matches!(shape, Shape::Named(_)) {
            return Err("a body is an object".into());
        }
        let (kind, how) = match body.get("required") == Some(&json!(true)) {
            true => (shape.rust(), "from_body"),
            false => (format!("Option<{}>", shape.rust()), "from_body_if_any"),
        };
        let _ = write!(fields, "body: {kind}, ");
        let _ = write!(read, "body: {how}(body)?, ");
    }

    let secret = answers(contract, types, operation, &id)?;
    let rule = rule(path, method, operation, &in_path, has_key, secret)?;
    let braced = |inside: String| match inside.is_empty() {
        true => String::new(),
        false => format!(" {{ {inside} }}"),
    };
    Ok(Operation {
        tag: tag.clone(),
        rule,
        asked: format!("{id}{}", braced(fields)),
        read: braced(read),
        changes: method != "get",
        id,
    })
}

fn json_schema(of: &Map<String, Value>) -> Fallible<&Value> {
    let content = map(of.get("content").ok_or("content is missing")?)?;
    only(content, &["application/json"])?;
    let json = map(content.get("application/json").ok_or("no JSON")?)?;
    json.get("schema")
        .ok_or_else(|| "schema is missing".to_owned())
}

/// Makes the types of what it answers when all is well. Returns the name of a secret among it.
fn answers(
    contract: &Contract,
    types: &mut Types,
    operation: &Map<String, Value>,
    id: &str,
) -> Fallible<Option<String>> {
    let mut secret = None;
    for (status, answer) in map(operation.get("responses").ok_or("responses is missing")?)? {
        let answer = map(contract.follow(answer)?)?;
        let Some(content) = answer.get("content").filter(|_| status.starts_with('2')) else {
            continue;
        };
        if map(content)?
            .keys()
            .all(|kind| NOT_JSON.contains(&kind.as_str()))
        {
            continue;
        }
        let schema = json_schema(answer)?;
        types.shape(schema, &format!("{id}Answer"))?;
        secret = secret.or(find_secret(contract, schema, 0)?);
    }
    Ok(secret)
}

fn find_secret(contract: &Contract, schema: &Value, depth: u8) -> Fallible<Option<String>> {
    if depth > 12 {
        return Err("a type has itself inside".into());
    }
    let within = contract.follow(schema)?;
    if let Some(properties) = within.get("properties") {
        for (name, of) in map(properties)? {
            let plain = name.to_ascii_lowercase();
            if ["secret", "token", "password"]
                .iter()
                .any(|word| plain.ends_with(word))
            {
                return Ok(Some(name.clone()));
            }
            if let Some(found) = find_secret(contract, of, depth + 1)? {
                return Ok(Some(found));
            }
        }
    }
    let lists = ["oneOf", "allOf"].iter().filter_map(|key| within.get(key));
    let inside = lists.filter_map(Value::as_array).flatten();
    for one in inside.chain(within.get("items")) {
        if let Some(found) = find_secret(contract, one, depth + 1)? {
            return Ok(Some(found));
        }
    }
    Ok(None)
}

/// Who may call it. Everything that doesn't fit together stops the generator.
fn rule(
    path: &str,
    method: &str,
    operation: &Map<String, Value>,
    in_path: &[String],
    has_key: bool,
    secret: Option<String>,
) -> Fallible<String> {
    let list = |name: &str| operation.get(name).map(list_of_text).transpose();
    let flag = |name: &str, or: bool| match operation.get(name) {
        None => Ok(or),
        Some(Value::Bool(set)) => Ok(*set),
        Some(_) => Err(format!("{name} is true or false")),
    };

    let actors = list("x-actors")?
        .filter(|actors| !actors.is_empty())
        .ok_or("x-actors is missing: say who may call it, or [public]")?;
    let public = actors == ["public"];
    if let Some(who) = actors.iter().find(|who| !KINDS.contains(&who.as_str()))
        && !public
    {
        return Err(format!("x-actors: {who} isn't anybody"));
    }
    let may = |who: &str| actors.iter().any(|actor| actor == who);

    let scopes = list("x-scopes")?;
    if scopes.is_some() != (may("service") || may("assistant")) {
        return Err("x-scopes goes with service and assistant, always".into());
    }
    let display_scopes = list("x-display-scopes")?;
    if display_scopes.is_some() != may("display") {
        return Err("x-display-scopes goes with display, always".into());
    }
    let child = operation.get("x-child-param").map(|name| {
        let name = name.as_str().unwrap_or_default();
        let known = in_path.iter().any(|parameter| parameter == name);
        known
            .then_some(name)
            .ok_or("x-child-param isn't in the path")
    });
    let child = child.transpose()?;
    if child.is_none() && in_path.iter().any(|name| name == "childId") && !public {
        return Err("a path with childId needs x-child-param".into());
    }
    let recent = flag("x-recent-auth", false)?;
    if recent && actors != ["adult"] {
        return Err("x-recent-auth is only for an operation of adults alone".into());
    }
    let command = flag("x-command", false)?;
    if command && public {
        return Err("a command needs somebody: its key belongs to the caller".into());
    }
    if command != has_key {
        return Err("x-command goes with the Idempotency-Key header, always".into());
    }
    let recorded = flag("x-record-response", command)?;
    if operation.contains_key("x-record-response") && !command {
        return Err("x-record-response is only for a command".into());
    }
    if recorded && let Some(secret) = secret {
        return Err(format!(
            "its answer has {secret}, so it needs x-record-response: false"
        ));
    }
    let body = match operation.get("x-body-limit") {
        None => BODY,
        Some(limit) => limit
            .as_u64()
            .filter(|limit| (1..=LARGEST_BODY).contains(limit))
            .ok_or("x-body-limit is from 1 to 1 MiB")?,
    };

    let actors: Vec<String> = actors
        .iter()
        .filter(|_| !public)
        .map(|who| format!("Kind::{}", pascal(who)))
        .collect();
    Ok(format!(
        "Rule {{ id: {id:?}, method: {method:?}, path: {path:?}, actors: &[{actors}], scopes: &{scopes:?}, \
         display_scopes: &{display_scopes:?}, child: {child:?}, recent_sign_in: {recent}, \
         command: {command}, recorded: {recorded}, body_limit: {body} }}",
        id = text(operation, "operationId")?,
        method = method.to_ascii_uppercase(),
        actors = actors.join(", "),
        scopes = scopes.unwrap_or_default(),
        display_scopes = display_scopes.unwrap_or_default(),
    ))
}

fn file(all: &[Operation]) -> String {
    let mut code = String::from(
        "use super::types::*;\nuse crate::access::{Kind, Rule};\nuse crate::limits::Invalid;\n\
         use crate::request::{Parameters, Written, from_body, from_body_if_any, from_query};\n\
         use jiff::civil::Date;\nuse uuid::Uuid;\n\n\
         /// Everything that can be asked, sorted by path.\n\
         #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]\npub enum Operation {\n",
    );
    for one in all {
        let _ = writeln!(code, "{},", one.id);
    }
    // Without their number, two branches that each add one can be merged.
    code += "}\n\nimpl Operation {\npub const ALL: &'static [Self] = &[\n";
    for one in all {
        let _ = writeln!(code, "Self::{},", one.id);
    }
    code += "];\n\n/// Where it is and who may call it.\npub const fn rule(self) -> &'static Rule {\nmatch self {\n";
    for one in all {
        let _ = writeln!(code, "Self::{} => &{},", one.id, one.rule);
    }
    code += "}\n}\n}\n\n";

    let mut tags: BTreeMap<&str, [Vec<&Operation>; 2]> = BTreeMap::new();
    for one in all {
        let [reads, changes] = tags.entry(&one.tag).or_default();
        match one.changes {
            true => changes.push(one),
            false => reads.push(one),
        }
    }
    let kinds = [("Read", "GET"), ("Change", "every other method")];
    code += "/// One request with everything that came with it, all of it within the contract's limits.\n\
             #[derive(Clone, Debug, PartialEq)]\npub enum Request {\n";
    for (tag, both) in &tags {
        for ((kind, _), some) in kinds.iter().zip(both) {
            if !some.is_empty() {
                let name = format!("{}{kind}", pascal(tag));
                let _ = writeln!(code, "{name}({name}),");
            }
        }
    }
    code += "}\n\n";
    for (tag, both) in &tags {
        for ((kind, methods), some) in kinds.iter().zip(both) {
            if some.is_empty() {
                continue;
            }
            let _ = write!(
                code,
                "/// `{tag}`, {methods}.\n#[derive(Clone, Debug, PartialEq)]\npub enum {}{kind} {{\n",
                pascal(tag)
            );
            for one in some {
                let _ = writeln!(code, "{},", one.asked);
            }
            code += "}\n\n";
        }
    }
    code += "/// Reads a request, and refuses one that the contract doesn't allow.\n\
             pub fn read(operation: Operation, parameters: &Parameters, query: &str, body: &[u8]) -> Result<Request, Invalid> {\n\
             Ok(match operation {\n";
    for one in all {
        let kind = if one.changes { "Change" } else { "Read" };
        let name = format!("{}{kind}", pascal(&one.tag));
        let _ = writeln!(
            code,
            "Operation::{id} => Request::{name}({name}::{id}{read}),",
            id = one.id,
            read = one.read
        );
    }
    code + "})\n}\n"
}
