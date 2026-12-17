//! 调用参数的 JSON Schema 校验（§8.6）。
//!
//! 实现的是 2020-12 的常用子集：`type`、`enum`、`const`、`required`、`properties`、
//! `additionalProperties`、`items`、`prefixItems`、长度 / 数值 / 数量上下限、`pattern`、
//! `allOf` / `anyOf` / `oneOf` / `not`、本文档内的 `$ref`（`#/$defs/…`、`#/definitions/…`）。
//! 网络 `$ref` 不解引用（规范 MUST NOT），视为通过。不认识的关键字忽略（宽进），
//! 宁可把边缘错误交给服务器，也不误拒合法调用。

use super::constants::{SCHEMA_CHECK_MAX_DEPTH, SCHEMA_CHECK_MAX_ERRORS};
use serde_json::{Map, Value};

const LOCAL_REF_PREFIX: &str = "#/";

struct Checker<'a> {
    root: &'a Value,
    errors: Vec<String>,
}

/// 返回人类可读的错误列表（最多 [`SCHEMA_CHECK_MAX_ERRORS`] 条）；空表示通过。
pub fn validate(schema: &Value, instance: &Value) -> Vec<String> {
    let mut checker = Checker {
        root: schema,
        errors: Vec::new(),
    };
    checker.check(schema, instance, "$", 0);
    checker.errors.truncate(SCHEMA_CHECK_MAX_ERRORS);
    checker.errors
}

fn type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(n) if n.is_i64() || n.is_u64() => "integer",
        Value::Number(n) if n.as_f64().is_some_and(|f| f.fract() == 0.0) => "integer",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn type_ok(expected: &str, value: &Value) -> bool {
    let actual = type_name(value);
    actual == expected || (expected == "number" && actual == "integer")
}

impl<'a> Checker<'a> {
    fn fail(&mut self, path: &str, message: String) {
        if self.errors.len() < SCHEMA_CHECK_MAX_ERRORS {
            self.errors.push(format!("{path}: {message}"));
        }
    }

    fn resolve(&self, reference: &str) -> Option<&'a Value> {
        let pointer = reference.strip_prefix('#')?;
        self.root.pointer(pointer)
    }

    fn passes(&self, schema: &Value, instance: &Value, depth: usize) -> bool {
        let mut probe = Checker {
            root: self.root,
            errors: Vec::new(),
        };
        probe.check(schema, instance, "$", depth);
        probe.errors.is_empty()
    }

    fn check(&mut self, schema: &Value, instance: &Value, path: &str, depth: usize) {
        if depth > SCHEMA_CHECK_MAX_DEPTH {
            return;
        }
        let schema = match schema {
            Value::Bool(true) => return,
            Value::Bool(false) => return self.fail(path, "no value is allowed here".into()),
            Value::Object(map) => map,
            _ => return,
        };
        if let Some(Value::String(reference)) = schema.get("$ref") {
            if reference.starts_with(LOCAL_REF_PREFIX) {
                if let Some(target) = self.resolve(reference) {
                    self.check(target, instance, path, depth + 1);
                }
            }
        }
        self.check_type(schema, instance, path);
        if let Some(Value::Array(options)) = schema.get("enum") {
            if !options.contains(instance) {
                self.fail(path, "value is not one of the allowed options".into());
            }
        }
        if let Some(expected) = schema.get("const") {
            if expected != instance {
                self.fail(path, "value does not match the required constant".into());
            }
        }
        self.check_combinators(schema, instance, path, depth);
        match instance {
            Value::Object(object) => self.check_object(schema, object, path, depth),
            Value::Array(items) => self.check_array(schema, items, path, depth),
            Value::String(text) => self.check_string(schema, text, path),
            Value::Number(number) => {
                if let Some(value) = number.as_f64() {
                    self.check_number(schema, value, path);
                }
            }
            _ => {}
        }
    }

    fn check_type(&mut self, schema: &Map<String, Value>, instance: &Value, path: &str) {
        let ok = match schema.get("type") {
            Some(Value::String(expected)) => type_ok(expected, instance),
            Some(Value::Array(options)) => options
                .iter()
                .filter_map(Value::as_str)
                .any(|expected| type_ok(expected, instance)),
            _ => true,
        };
        if !ok {
            self.fail(
                path,
                format!("expected {}, got {}", schema["type"], type_name(instance)),
            );
        }
    }

    fn check_combinators(
        &mut self,
        schema: &Map<String, Value>,
        instance: &Value,
        path: &str,
        depth: usize,
    ) {
        if let Some(Value::Array(all)) = schema.get("allOf") {
            for sub in all {
                self.check(sub, instance, path, depth + 1);
            }
        }
        if let Some(Value::Array(any)) = schema.get("anyOf") {
            if !any.iter().any(|sub| self.passes(sub, instance, depth + 1)) {
                self.fail(path, "value matches none of anyOf".into());
            }
        }
        if let Some(Value::Array(one)) = schema.get("oneOf") {
            let count = one
                .iter()
                .filter(|sub| self.passes(sub, instance, depth + 1))
                .count();
            if count != 1 {
                self.fail(
                    path,
                    format!("value must match exactly one of oneOf (matched {count})"),
                );
            }
        }
        if let Some(not) = schema.get("not") {
            if self.passes(not, instance, depth + 1) {
                self.fail(path, "value matches a forbidden schema".into());
            }
        }
    }

    fn check_object(
        &mut self,
        schema: &Map<String, Value>,
        object: &Map<String, Value>,
        path: &str,
        depth: usize,
    ) {
        if let Some(Value::Array(required)) = schema.get("required") {
            for key in required.iter().filter_map(Value::as_str) {
                if !object.contains_key(key) {
                    self.fail(path, format!("missing required property `{key}`"));
                }
            }
        }
        let properties = schema.get("properties").and_then(Value::as_object);
        for (key, value) in object {
            let child = format!("{path}.{key}");
            match properties.and_then(|props| props.get(key)) {
                Some(sub) => self.check(sub, value, &child, depth + 1),
                None => match schema.get("additionalProperties") {
                    Some(Value::Bool(false)) => {
                        self.fail(path, format!("unexpected property `{key}`"))
                    }
                    Some(sub @ Value::Object(_)) => self.check(sub, value, &child, depth + 1),
                    _ => {}
                },
            }
        }
    }

    fn check_array(
        &mut self,
        schema: &Map<String, Value>,
        items: &[Value],
        path: &str,
        depth: usize,
    ) {
        let len = items.len() as u64;
        if schema
            .get("minItems")
            .and_then(Value::as_u64)
            .is_some_and(|min| len < min)
        {
            self.fail(path, "too few items".into());
        }
        if schema
            .get("maxItems")
            .and_then(Value::as_u64)
            .is_some_and(|max| len > max)
        {
            self.fail(path, "too many items".into());
        }
        let prefix = schema.get("prefixItems").and_then(Value::as_array);
        let prefix_len = prefix.map_or(0, Vec::len);
        for (index, item) in items.iter().enumerate() {
            let child = format!("{path}[{index}]");
            if let Some(sub) = prefix.and_then(|p| p.get(index)) {
                self.check(sub, item, &child, depth + 1);
            } else if index >= prefix_len {
                if let Some(sub) = schema.get("items") {
                    self.check(sub, item, &child, depth + 1);
                }
            }
        }
    }

    fn check_string(&mut self, schema: &Map<String, Value>, text: &str, path: &str) {
        let len = text.chars().count() as u64;
        if schema
            .get("minLength")
            .and_then(Value::as_u64)
            .is_some_and(|min| len < min)
        {
            self.fail(path, "string is too short".into());
        }
        if schema
            .get("maxLength")
            .and_then(Value::as_u64)
            .is_some_and(|max| len > max)
        {
            self.fail(path, "string is too long".into());
        }
        if let Some(Value::String(pattern)) = schema.get("pattern") {
            // 无法编译的正则不怪调用方，交给服务器判断。
            if let Ok(re) = regex::Regex::new(pattern) {
                if !re.is_match(text) {
                    self.fail(path, format!("string does not match pattern `{pattern}`"));
                }
            }
        }
    }

    fn check_number(&mut self, schema: &Map<String, Value>, value: f64, path: &str) {
        let bound = |key: &str| schema.get(key).and_then(Value::as_f64);
        if bound("minimum").is_some_and(|min| value < min)
            || bound("exclusiveMinimum").is_some_and(|min| value <= min)
        {
            self.fail(path, "number is below the minimum".into());
        }
        if bound("maximum").is_some_and(|max| value > max)
            || bound("exclusiveMaximum").is_some_and(|max| value >= max)
        {
            self.fail(path, "number is above the maximum".into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema() -> Value {
        json!({
            "type": "object",
            "required": ["title"],
            "properties": {
                "title": {"type": "string", "minLength": 1},
                "count": {"type": "integer", "minimum": 0, "maximum": 10},
                "kind": {"enum": ["bug", "feature"]},
                "labels": {"type": "array", "items": {"$ref": "#/$defs/label"}, "maxItems": 2},
                "remote": {"$ref": "https://example.com/schema.json"}
            },
            "additionalProperties": false,
            "$defs": {"label": {"type": "string", "pattern": "^[a-z]+$"}}
        })
    }

    #[test]
    fn valid_instance_passes() {
        let ok = json!({"title": "x", "count": 3, "kind": "bug", "labels": ["a"], "remote": 1});
        assert!(validate(&schema(), &ok).is_empty());
        assert!(
            validate(&json!({"type": "number"}), &json!(3)).is_empty(),
            "integer is a number"
        );
    }

    #[test]
    fn violations_are_reported() {
        let bad = json!({"count": 11, "kind": "x", "labels": ["A", "b", "c"], "extra": true});
        let errors = validate(&schema(), &bad);
        let text = errors.join("\n");
        for needle in [
            "missing required property `title`",
            "above the maximum",
            "allowed options",
            "does not match pattern",
            "too many items",
            "unexpected property `extra`",
        ] {
            assert!(text.contains(needle), "{needle} in {text}");
        }
    }

    #[test]
    fn combinators_and_type_lists() {
        let any = json!({"anyOf": [{"type": "string"}, {"type": "null"}]});
        assert!(validate(&any, &json!(null)).is_empty());
        assert!(!validate(&any, &json!(1)).is_empty());
        let one = json!({"oneOf": [{"type": "integer"}, {"type": "number"}]});
        assert!(!validate(&one, &json!(1)).is_empty(), "matches both");
        assert!(validate(&json!({"type": ["string", "null"]}), &json!(null)).is_empty());
        assert!(!validate(&json!({"not": {"type": "string"}}), &json!("x")).is_empty());
        assert!(!validate(&json!(false), &json!(1)).is_empty());
    }

    #[test]
    fn self_reference_is_bounded() {
        let looped = json!({"$ref": "#"});
        assert!(validate(&looped, &json!(1)).is_empty());
    }
}
