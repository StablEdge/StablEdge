//! `/sync` 的「编辑选项」：初值取自已有绑定、保存带上新选项（并上凭证类型、启用照旧）、
//! 工作项类型从列表选中后回填、列不出来照样手填、老宿主不给选项键时没有这个动作。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::sync_panel::SyncPanel;
use super::tests::{called, stays, THEME};
use super::*;
use crate::i18n::t;
use crate::protocol::sync as m;

/// 一个带两个选项键（第二个是工作项类型）、开着虚拟凭证的平台，加一个老宿主形状的平台。
fn panel_with(options: Value) -> SyncPanel {
    let mut panel = SyncPanel::new(true, false).expect("tab");
    let platforms = json!({"items": [{
        "platform": "p1",
        "credentialFields": [],
        "storedFields": [],
        "binding": {"target": "space", "options": options, "enabled": false, "revision": 4},
        "option_keys": ["area", "type_key"],
        "typed_option": "type_key",
        "token_options": {"token_kind": "dev"},
    }, {
        "platform": "old",
        "credentialFields": [],
        "storedFields": [],
        "binding": {"target": "o/r", "options": {}, "enabled": true, "revision": 1},
    }]});
    panel.fill(Slot::Platforms, Ok(platforms));
    panel.fill(Slot::Conflicts, Ok(json!({"items": []})));
    panel
}

fn typed(panel: &mut SyncPanel, text: &str) {
    for c in text.chars() {
        panel.key(KeyCode::Char(c));
    }
}

#[test]
fn initial_values_come_from_the_existing_binding_and_are_not_masked() {
    let mut panel = panel_with(json!({"area": "north", "type_key": "story", "token_kind": "dev"}));
    assert!(stays(panel.key(KeyCode::Char('o'))));
    let editing = panel.options.as_ref().expect("form");
    assert_eq!(editing.form.values, ["north", "story"]);
    assert!(!editing.form.masked);
    assert!(editing.form.footer()[0].0.contains("north"));
    assert_eq!(editing.form.labels[1], t("tui:sync.options.typed"));
}

#[test]
fn saving_sends_new_options_with_token_options_and_keeps_enabled() {
    let mut panel = panel_with(json!({"area": "north", "type_key": "story", "stale": "x"}));
    panel.key(KeyCode::Char('o'));
    panel.key(KeyCode::Backspace);
    typed(&mut panel, "s");
    panel.key(KeyCode::Enter);
    let (method, params, then) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::ISSUE_SYNC_BINDING_SAVE);
    assert_eq!(then, Then::Reload);
    assert_eq!(
        params,
        json!({
            "platform": "p1",
            "target": "space",
            "options": {"area": "norts", "type_key": "story", "token_kind": "dev"},
            "enabled": false,
            "baseRevision": 4,
        })
    );
    assert!(panel.options.is_none());
}

#[test]
fn picking_a_work_item_type_fills_it_in() {
    let mut panel = panel_with(json!({"area": "north"}));
    panel.key(KeyCode::Char('o'));
    // 第一步不是类型：Tab 不去列表。
    assert!(stays(panel.key(KeyCode::Tab)));
    panel.key(KeyCode::Enter);
    let (method, params, then) = called(panel.key(KeyCode::Tab));
    assert_eq!(method, m::ISSUE_SYNC_WORK_ITEM_TYPES);
    assert_eq!(
        params,
        json!({"platform": "p1", "target": "space", "options": {"token_kind": "dev"}})
    );
    assert_eq!(then, Then::Types);
    let listed = json!({"items": [{"target": "story", "label": "Story"}, {"target": "bug", "label": "Bug"}]});
    assert_eq!(panel.accept(&then, &listed), None);
    let view = panel.view(THEME.glyphs());
    assert_eq!(view.rows.len(), 3, "小标题加两项");
    panel.key(KeyCode::Down);
    assert!(stays(panel.key(KeyCode::Enter)));
    let editing = panel.options.as_ref().unwrap();
    assert!(editing.types.is_none());
    assert_eq!(editing.form.values, ["north", "bug"]);
    let (_, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(params["options"]["type_key"], "bug");
}

#[test]
fn empty_type_lists_say_so_and_manual_entry_still_works() {
    let mut panel = panel_with(json!({}));
    panel.key(KeyCode::Char('o'));
    panel.key(KeyCode::Enter);
    let (_, _, then) = called(panel.key(KeyCode::Tab));
    assert_eq!(
        panel.accept(&then, &json!({"items": []})),
        Some(t("tui:sync.options.typesEmpty"))
    );
    typed(&mut panel, "task");
    let (_, params, _) = called(panel.key(KeyCode::Enter));
    assert_eq!(params["options"]["type_key"], "task");
}

#[test]
fn old_hosts_without_option_keys_get_no_action() {
    let mut panel = panel_with(json!({}));
    panel.key(KeyCode::Down);
    assert!(stays(panel.key(KeyCode::Char('o'))));
    assert!(panel.options.is_none());
    let hints = panel.view(THEME.glyphs()).hints;
    assert!(!hints.iter().any(|(_, d)| d == "tui:sync.hint.options"));
    panel.key(KeyCode::Up);
    let hints = panel.view(THEME.glyphs()).hints;
    assert!(hints.iter().any(|(_, d)| d == "tui:sync.hint.options"));
}
