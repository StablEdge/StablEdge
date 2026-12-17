use super::*;
use serde_json::json;

fn clause(left: &str, operator: ConditionOperator, right: &str) -> ConditionClause {
    ConditionClause {
        left: left.into(),
        operator,
        right: right.into(),
    }
}

#[test]
fn equality_follows_js_stringify() {
    assert!(evaluate(
        ConditionOperator::Is,
        Some(&json!(5)),
        &json!("5")
    ));
    assert!(evaluate(
        ConditionOperator::Is,
        Some(&json!(true)),
        &json!("true")
    ));
    assert!(evaluate(ConditionOperator::Is, None, &json!("")));
    assert!(evaluate(
        ConditionOperator::Is,
        Some(&json!({"a": 1})),
        &json!({"a": 1})
    ));
    assert!(!evaluate(
        ConditionOperator::Is,
        Some(&json!([1])),
        &json!("1")
    ));
}

#[test]
fn contains_handles_arrays_objects_and_strings() {
    assert!(evaluate(
        ConditionOperator::Contains,
        Some(&json!([1, 2])),
        &json!("2")
    ));
    assert!(evaluate(
        ConditionOperator::Contains,
        Some(&json!({"k": 0})),
        &json!("k")
    ));
    assert!(evaluate(
        ConditionOperator::Contains,
        Some(&json!("hello")),
        &json!("ell")
    ));
    assert!(evaluate(
        ConditionOperator::NotContains,
        Some(&json!("hello")),
        &json!("z")
    ));
}

#[test]
fn numeric_comparisons_use_js_number() {
    assert!(evaluate(
        ConditionOperator::Gt,
        Some(&json!("10")),
        &json!("9")
    ));
    assert!(evaluate(
        ConditionOperator::Eq,
        Some(&json!("0x10")),
        &json!(16)
    ));
    assert!(evaluate(
        ConditionOperator::Eq,
        Some(&json!(" ")),
        &json!(0)
    ));
    assert!(evaluate(
        ConditionOperator::Eq,
        Some(&Value::Null),
        &json!(0)
    ));
    assert!(!evaluate(
        ConditionOperator::Eq,
        Some(&json!("inf")),
        &json!("inf")
    ));
    assert!(!evaluate(ConditionOperator::Lt, None, &json!(1)));
    assert!(!evaluate(
        ConditionOperator::Ge,
        Some(&json!("abc")),
        &json!(1)
    ));
}

#[test]
fn empty_checks() {
    for value in [Value::Null, json!(""), json!([]), json!({})] {
        assert!(evaluate(ConditionOperator::Empty, Some(&value), &json!("")));
    }
    assert!(evaluate(
        ConditionOperator::NotEmpty,
        Some(&json!(0)),
        &json!("")
    ));
}

#[test]
fn clause_groups_fall_back_and_short_circuit() {
    let outputs = FlowOutputs::new();
    let data = json!("yes");
    let and = ConditionLogicalOperator::And;
    let or = ConditionLogicalOperator::Or;
    assert_eq!(clauses_match(and, &[], None, &outputs), Ok(true));
    let is_yes = clause(" ", ConditionOperator::Is, "yes");
    assert_eq!(
        clauses_match(and, std::slice::from_ref(&is_yes), Some(&data), &outputs),
        Ok(true)
    );
    // `or` 第一条已成立，第二条里的坏引用不会被解析。
    let broken = clause("{{x.y}}", ConditionOperator::Is, "1");
    assert_eq!(
        clauses_match(or, &[is_yes, broken.clone()], Some(&data), &outputs),
        Ok(true)
    );
    assert!(clauses_match(and, &[broken], Some(&data), &outputs).is_err());
}
