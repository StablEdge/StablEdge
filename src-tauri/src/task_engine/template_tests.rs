use super::*;
use serde_json::json;

fn outputs() -> FlowOutputs {
    let mut out = FlowOutputs::new();
    let mut a = super::super::registry::Outputs::new();
    a.insert("list".into(), json!([1, 2]));
    a.insert("name".into(), json!("Ada"));
    a.insert("none".into(), Value::Null);
    out.insert("a".into(), a);
    out
}

#[test]
fn exact_reference_keeps_the_type() {
    assert_eq!(resolve_value("{{a.list}}", &outputs()), Ok(json!([1, 2])));
    assert_eq!(resolve_value("{{a.none}}", &outputs()), Ok(Value::Null));
}

#[test]
fn embedded_references_are_stringified() {
    assert_eq!(
        resolve_string("hi {{a.name}} {{a.none}}!", &outputs()),
        Ok("hi Ada !".to_string())
    );
    assert_eq!(
        resolve_string("{{a.list}}x", &outputs()),
        Ok("[\n  1,\n  2\n]x".to_string())
    );
    assert_eq!(resolve_string("plain", &outputs()), Ok("plain".to_string()));
}

#[test]
fn missing_reference_fails_with_the_ref() {
    let err = resolve_value("x {{b.port}}", &outputs()).expect_err("b has not run");
    assert_eq!(
        err.render(),
        r#"{"textKey":"hostRun.varUnavailable","params":{"ref":"{{b.port}}"}}"#
    );
}

#[test]
fn numbers_print_like_js() {
    assert_eq!(stringify(Some(&json!(5.0))), "5");
    assert_eq!(stringify(Some(&json!(0.5))), "0.5");
    assert_eq!(stringify(Some(&json!(true))), "true");
    assert_eq!(stringify(None), "");
    assert_eq!(
        compact_json(Some(&json!({"n": 2.0}))),
        Some(r#"{"n":2}"#.into())
    );
}
