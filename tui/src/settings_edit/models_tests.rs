use crossterm::event::KeyCode;
use serde_json::json;

use super::*;
use crate::protocol::settings_write as m;
use crate::settings_edit::{Section, SettingsPanel};
use crate::sync_panels::Action;

fn data() -> Value {
    json!({
        "assignments": {"agent": "auto", "planner": "model-a"},
        "efforts": {},
        "slots": ["agent", "planner"],
        "models": ["model-a", "model-b"],
        "fallback_models": ["model-b"],
        "prompt_cache_ttl": "5m",
        "prompt_cache_ttls": ["5m", "1h"],
        "limits": {"fallback_models": {"max_items": 10}},
    })
}

#[test]
fn slots_come_first_and_cycle_through_auto_and_the_catalog() {
    let items = items(&data());
    let keys: Vec<&str> = items.iter().map(|item| item.key.as_str()).collect();
    assert_eq!(
        keys,
        ["agent", "planner", "fallback_models", "prompt_cache_ttl"]
    );
    assert_eq!(
        items[0].edit,
        Edit::Choice(vec![
            "auto".to_owned(),
            "model-a".to_owned(),
            "model-b".to_owned()
        ])
    );
    assert_eq!(items[1].value, json!("model-a"));
    assert_eq!(items[2].edit, Edit::Lines(COUNT));
    assert_eq!(
        items[3].edit,
        Edit::Choice(vec!["5m".to_owned(), "1h".to_owned()])
    );
}

#[test]
fn unreachable_sidecar_leaves_only_the_host_fields() {
    let items = items(&json!({"fallback_models": null, "prompt_cache_ttl": null}));
    assert_eq!(items.len(), LABELS.len());
    assert_eq!(items[0].value, Value::Null);
}

#[test]
fn slot_writes_are_wrapped_in_assignments_with_a_slot_base() {
    let items = items(&data());
    assert_eq!(
        params(&items[1], json!("model-b")),
        json!({
            "assignments": {"planner": "model-b"},
            "base": {"assignments": {"planner": "model-a"}},
        })
    );
    assert_eq!(
        params(&items[3], json!("1h")),
        json!({"prompt_cache_ttl": "1h", "base": {"prompt_cache_ttl": "5m"}})
    );
}

fn panel() -> SettingsPanel {
    let mut panel = SettingsPanel::new(Section::Models);
    panel.fill(Ok(data()));
    panel
}

#[test]
fn enter_on_a_slot_sends_the_next_model() {
    let mut panel = panel();
    let Action::Call(request) = panel.key(KeyCode::Enter) else {
        panic!("expected a host call");
    };
    assert_eq!(request.method, m::MODELS_SET);
    assert_eq!(
        request.params,
        json!({
            "assignments": {"agent": "model-a"},
            "base": {"assignments": {"agent": "auto"}},
        })
    );
}

#[test]
fn fallback_chain_goes_through_the_external_editor() {
    let mut panel = panel();
    for _ in 0..2 {
        assert!(matches!(panel.key(KeyCode::Down), Action::Stay));
    }
    let Action::Edit(edit) = panel.key(KeyCode::Enter) else {
        panic!("expected the external editor");
    };
    assert_eq!(edit.initial, "model-b");
    let Action::Call(request) = panel.edited(Some("model-a\n model-b \n".to_owned())) else {
        panic!("expected a host call");
    };
    assert_eq!(
        request.params,
        json!({
            "fallback_models": ["model-a", "model-b"],
            "base": {"fallback_models": ["model-b"]},
        })
    );
}
