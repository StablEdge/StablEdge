//! 安全设置面板：各项摊开（本对话那一项只在对话里有）、几选一轮换、卡片类别整份替换、写参数带对话 id。

use crossterm::event::KeyCode;
use serde_json::json;

use super::*;
use crate::protocol::settings_write as m;
use crate::settings_edit::{Section, SettingsPanel};
use crate::sync_panels::Action;

fn data() -> Value {
    json!({
        "confirmation_enabled": true,
        "approval_timeout_seconds": 120,
        "untimed_card_categories": ["shell"],
        "access_scope": {"global": "restricted", "effective": "full", "source": "thread"},
        "terminal_logs_readable": false,
        "card_timeout_categories": ["file_edit", "shell", "memory"],
        "limits": {"approval_timeout_seconds": {"min": 60, "max": 360}},
    })
}

fn keys(items: &[Item]) -> Vec<&str> {
    items.iter().map(|item| item.key.as_str()).collect()
}

fn params(action: Action) -> Value {
    match action {
        Action::Call(request) => {
            assert_eq!(request.method, m::SAFETY_SET);
            request.params
        }
        _ => panic!("expected a host call"),
    }
}

#[test]
fn items_list_the_thread_scope_only_inside_a_thread() {
    let outside = items(&data(), false);
    assert_eq!(
        keys(&outside),
        [
            "confirmation_enabled",
            "approval_timeout_seconds",
            "access_scope",
            "terminal_logs_readable",
            "file_edit",
            "shell",
            "memory",
        ]
    );
    assert_eq!(
        outside[1].edit,
        Edit::Count {
            min: Some(60),
            max: Some(360)
        }
    );
    assert_eq!(outside[2].value, json!("restricted"));
    assert_eq!(outside[5].value, json!(true));
    assert_eq!(outside[4].value, json!(false));
    let inside = items(&data(), true);
    assert_eq!(inside[3].key, "thread_access_scope");
    assert_eq!(inside[3].value, json!("full"));
    // 老 sidecar 没给类别全集：不列类别项。
    assert_eq!(items(&json!({}), false).len(), 4);
}

#[test]
fn choice_cycles_through_the_options() {
    let Edit::Choice(options) = scope_choice() else {
        panic!("expected a choice");
    };
    assert_eq!(next_choice(&options, &json!("restricted")), json!("full"));
    assert_eq!(next_choice(&options, &json!("full")), json!("restricted"));
    assert_eq!(next_choice(&options, &Value::Null), json!("restricted"));
    assert_eq!(next_choice(&[], &json!("full")), Value::Null);
}

#[test]
fn member_toggle_replaces_the_whole_list_in_host_order() {
    let all = items(&data(), false);
    let memory = &all[6];
    let added = member_params(&data(), memory, fields::UNTIMED_CARD_CATEGORIES);
    assert_eq!(
        added,
        json!({
            "untimed_card_categories": ["shell", "memory"],
            "base": {"untimed_card_categories": ["shell"]},
        })
    );
    let shell = &all[5];
    let removed = member_params(&data(), shell, fields::UNTIMED_CARD_CATEGORIES);
    assert_eq!(removed["untimed_card_categories"], json!([]));
    let file_edit = &all[4];
    let first = member_params(&data(), file_edit, fields::UNTIMED_CARD_CATEGORIES);
    assert_eq!(
        first["untimed_card_categories"],
        json!(["file_edit", "shell"])
    );
}

#[test]
fn panel_in_a_thread_sends_the_thread_id_on_get_and_set() {
    let mut panel = SettingsPanel::new(Section::Safety).with_thread(Some("t1".to_owned()));
    let loads = panel.loads();
    assert_eq!(loads[0].method, m::SAFETY_GET);
    assert_eq!(loads[0].params, json!({"thread_id": "t1"}));
    panel.fill(Ok(data()));
    for _ in 0..3 {
        assert!(matches!(panel.key(KeyCode::Down), Action::Stay));
    }
    let sent = params(panel.key(KeyCode::Enter));
    assert_eq!(
        sent,
        json!({
            "thread_access_scope": "restricted",
            "base": {"thread_access_scope": "full"},
            "thread_id": "t1",
        })
    );
    // 别的组不带对话 id。
    let mut runtime = SettingsPanel::new(Section::Runtime).with_thread(Some("t1".to_owned()));
    assert_eq!(runtime.loads()[0].params, json!({}));
}

#[test]
fn panel_outside_a_thread_toggles_confirmation_without_thread_id() {
    let mut panel = SettingsPanel::new(Section::Safety);
    panel.fill(Ok(data()));
    let sent = params(panel.key(KeyCode::Enter));
    assert_eq!(
        sent,
        json!({"confirmation_enabled": false, "base": {"confirmation_enabled": true}})
    );
    let view = panel.view(crate::theme::GlyphSet::Full.glyphs());
    assert_eq!(view.rows.len(), 7);
}

/// 桥 1.9.0 的命令行无人值守权限：宿主给了才列，排在终端日志后面，Enter 往下一档轮换。
#[test]
fn cli_profile_is_listed_only_when_the_host_has_it() {
    let mut with_profile = data();
    with_profile["cli_unattended_profile"] = json!("read-only");
    let all = items(&with_profile, false);
    assert_eq!(all[4].key, "cli_unattended_profile");
    assert_eq!(all[4].value, json!("read-only"));
    let Edit::Choice(options) = &all[4].edit else {
        panic!("expected a choice");
    };
    assert_eq!(options, &["read-only", "workspace-write", "full"]);
    assert_eq!(
        next_choice(options, &json!("read-only")),
        json!("workspace-write")
    );
    assert!(items(&data(), false)
        .iter()
        .all(|item| item.key != "cli_unattended_profile"));

    let mut panel = SettingsPanel::new(Section::Safety);
    panel.fill(Ok(with_profile));
    for _ in 0..4 {
        assert!(matches!(panel.key(KeyCode::Down), Action::Stay));
    }
    let sent = params(panel.key(KeyCode::Enter));
    assert_eq!(
        sent,
        json!({
            "cli_unattended_profile": "workspace-write",
            "base": {"cli_unattended_profile": "read-only"},
        })
    );
}
