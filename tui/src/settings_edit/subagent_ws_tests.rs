use crossterm::event::KeyCode;
use serde_json::json;

use super::*;
use crate::protocol::settings_write as m;
use crate::settings_edit::{Section, SettingsPanel};
use crate::sync_panels::Action;

fn data() -> Value {
    json!({
        "idle_days": 7,
        "max_repo_gb": null,
        "shadow_warn_gb": 5,
        "shadow_excludes": ["node_modules/", "target/"],
        "limits": {
            "idle_days": {"min": 1, "max": 30},
            "max_repo_gb": {"min": 1, "max": 500},
            "shadow_warn_gb": {"min": 1, "max": 500},
            "shadow_excludes": {"max_items": 50, "max_chars": 200},
        },
    })
}

#[test]
fn numbers_carry_host_limits_and_gb_fields_may_be_empty() {
    let items = items(&data());
    assert_eq!(
        items[0].edit,
        Edit::Count {
            min: Some(1),
            max: Some(30)
        }
    );
    assert_eq!(
        items[1].edit,
        Edit::OptionalCount {
            min: Some(1),
            max: Some(500)
        }
    );
    assert_eq!(items[1].value, Value::Null);
    assert_eq!(items[3].edit, Edit::Lines(RULES));
}

#[test]
fn rules_round_trip_through_the_editor_one_per_line() {
    let items = items(&data());
    let rules = &items[3];
    assert_eq!(initial(rules), "node_modules/\ntarget/");
    let sent = params(rules, "  node_modules/\n\n dist/ \n");
    assert_eq!(sent["shadow_excludes"], json!(["node_modules/", "dist/"]));
    assert_eq!(
        sent["base"]["shadow_excludes"],
        json!(["node_modules/", "target/"])
    );
    // 全删空就是清空规则。
    assert_eq!(params(rules, "\n  \n")["shadow_excludes"], json!([]));
}

#[test]
fn summary_counts_rules_and_leaves_missing_to_the_default() {
    let items = items(&data());
    assert!(summary(&items[3]).is_some());
    let missing = super::items(&json!({}));
    assert_eq!(summary(&missing[3]), None);
}

fn panel() -> SettingsPanel {
    let mut panel = SettingsPanel::new(Section::SubagentWs);
    panel.fill(Ok(data()));
    panel
}

#[test]
fn empty_input_on_a_gb_field_sends_null() {
    let mut panel = panel();
    assert!(matches!(panel.key(KeyCode::Down), Action::Stay));
    assert!(matches!(panel.key(KeyCode::Enter), Action::Stay));
    assert!(panel.form.is_some());
    let Action::Call(request) = panel.key(KeyCode::Enter) else {
        panic!("expected a host call");
    };
    assert_eq!(request.method, m::SUBAGENT_WS_SET);
    assert_eq!(
        request.params,
        json!({"max_repo_gb": null, "base": {"max_repo_gb": null}})
    );
}

#[test]
fn rules_go_through_the_external_editor() {
    let mut panel = panel();
    for _ in 0..3 {
        assert!(matches!(panel.key(KeyCode::Down), Action::Stay));
    }
    let Action::Edit(edit) = panel.key(KeyCode::Enter) else {
        panic!("expected the external editor");
    };
    assert_eq!(edit.extension, EXTENSION);
    assert_eq!(edit.initial, "node_modules/\ntarget/");
    let Action::Call(request) = panel.edited(Some("dist/\n".to_owned())) else {
        panic!("expected a host call");
    };
    assert_eq!(request.params["shadow_excludes"], json!(["dist/"]));
}
