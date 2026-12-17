use serde_json::json;

use super::*;
use crate::tui_bridge::protocol::reply_line;

fn code_of(error: BridgeError) -> serde_json::Value {
    let line = reply_line(1, &Err(error));
    serde_json::from_str::<Value>(&line).unwrap_or_default()["error"]["code"].clone()
}

#[test]
fn claims_exactly_its_own_methods() {
    for method in methods::ALL {
        assert!(handles(method), "{method}");
    }
    // 只读设置照旧归 `settings.rs`；前缀相同的未知方法也不认。
    for method in [
        "settings.safety",
        "settings.runtime",
        "settings.runtime.reset",
        "settings.",
    ] {
        assert!(!handles(method), "{method}");
    }
}

#[test]
fn every_section_lists_its_methods_in_all() {
    let mut sections: Vec<&str> = runtime::METHODS
        .iter()
        .chain(prompt_supplement::METHODS.iter())
        .chain(safety::METHODS.iter())
        .chain(web_research::METHODS.iter())
        .chain(subagent_ws::METHODS.iter())
        .chain(models::METHODS.iter())
        .copied()
        .collect();
    let mut all = methods::ALL.to_vec();
    sections.sort_unstable();
    all.sort_unstable();
    assert_eq!(sections, all);
}

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄。
    assert_eq!(
        capabilities(),
        vec![
            "settings.write",
            "settings.write.runtime",
            "settings.write.prompt_supplement",
            "settings.write.safety",
            "settings.write.web_research",
            "settings.write.subagent_ws",
            "settings.write.models",
        ]
    );
}

#[test]
fn pick_skips_missing_fields_and_checks_kinds() {
    let specs = [("flag", Kind::Bool), ("count", Kind::Count)];
    let picked = pick(&json!({"flag": true, "other": 1}), &specs).unwrap_or_default();
    assert_eq!(Value::Object(picked), json!({"flag": true}));

    let wrong_bool = pick(&json!({"flag": "yes"}), &specs).err();
    assert_eq!(
        wrong_bool.map(code_of),
        Some(json!(
            crate::tui_bridge::protocol_settings_write::codes::SETTINGS_INVALID
        ))
    );
    let negative = pick(&json!({"count": -1}), &specs).err();
    assert!(negative.is_some());
    let fraction = pick(&json!({"count": 1.5}), &specs).err();
    assert!(fraction.is_some());
}

#[test]
fn text_kinds_check_strings_and_string_lists() {
    let specs = [("name", Kind::Text), ("list", Kind::TextList)];
    assert!(pick(&json!({"name": "a", "list": ["x", "y"]}), &specs).is_ok());
    assert!(pick(&json!({"list": []}), &specs).is_ok());
    assert!(pick(&json!({"name": 1}), &specs).is_err());
    assert!(pick(&json!({"list": ["x", 2]}), &specs).is_err());
    assert!(pick(&json!({"list": "x"}), &specs).is_err());
}

#[test]
fn count_or_null_accepts_null_but_not_negative() {
    let specs = [("cap", Kind::CountOrNull)];
    assert!(pick(&json!({"cap": null}), &specs).is_ok());
    assert!(pick(&json!({"cap": 4}), &specs).is_ok());
    assert!(pick(&json!({"cap": -4}), &specs).is_err());
    assert!(pick(&json!({"cap": "4"}), &specs).is_err());
}

#[test]
fn loosening_needs_a_second_confirmed_request() {
    let change = Change {
        field: "confirmation_enabled",
        from: json!(true),
        to: json!(false),
    };
    let line = reply_line(1, &Err(confirm_required(&[change])));
    let reply = serde_json::from_str::<Value>(&line).unwrap_or_default();
    assert_eq!(
        reply["error"]["code"],
        json!(crate::tui_bridge::protocol::manage::codes::MANAGE_CONFIRM_REQUIRED)
    );
    assert_eq!(
        reply["error"]["changes"],
        json!([{"field": "confirmation_enabled", "from": true, "to": false}])
    );
    assert!(!confirmed(&json!({})));
    assert!(!confirmed(&json!({"confirm": "yes"})));
    assert!(confirmed(&json!({"confirm": true})));
}

#[test]
fn base_is_only_an_object() {
    assert!(base(&json!({})).is_none());
    assert!(base(&json!({"base": null})).is_none());
    assert_eq!(
        base(&json!({"base": {"max_iterations": 3}})).map(Map::len),
        Some(1)
    );
}
