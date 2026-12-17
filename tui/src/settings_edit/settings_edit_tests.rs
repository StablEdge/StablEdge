//! `/settings <组>` 面板：组名解析、各项摊开、按键发出的写参数（带 `base`）、过期刷新、
//! 放宽确认、别处改了要不要重拉。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{Edit, Section, SettingsPanel};
use crate::msg::RemoteError;
use crate::protocol::settings_write::{self as m, codes};
use crate::protocol::threads_manage::codes::CONFIRM_REQUIRED;
use crate::sync_panels::{Action, Request, Then};
use crate::theme::{GlyphSet, Tone};

fn runtime_data() -> Value {
    json!({
        "harness_enabled": false,
        "lite_granular_todos_enabled": true,
        "max_iterations": 50,
        "subagent_max_concurrency": null,
        "limits": {
            "max_iterations": {"min": 0, "max": 999},
            "subagent_max_concurrency": {"min": 1, "max": 8},
        },
    })
}

fn prompt_data() -> Value {
    json!({
        "pipelines": ["agent", "chat"],
        "items": [{"pipeline": "agent", "content": "hi", "enabled": true}],
        "max_chars": 20000,
    })
}

fn panel(section: Section, data: Value) -> SettingsPanel {
    let mut panel = SettingsPanel::new(section);
    panel.fill(Ok(data));
    panel
}

fn call(action: Action) -> Request {
    match action {
        Action::Call(request) => request,
        _ => panic!("expected a host call"),
    }
}

fn stays(action: Action) -> bool {
    matches!(action, Action::Stay)
}

fn type_text(panel: &mut SettingsPanel, text: &str) {
    for c in text.chars() {
        assert!(stays(panel.key(KeyCode::Char(c))));
    }
}

#[test]
fn section_names_parse_case_and_dash_insensitively() {
    assert_eq!(Section::parse("runtime"), Some(Section::Runtime));
    assert_eq!(Section::parse(" Runtime "), Some(Section::Runtime));
    assert_eq!(
        Section::parse("prompt-supplement"),
        Some(Section::PromptSupplement)
    );
    assert_eq!(
        Section::parse("PROMPT_SUPPLEMENT"),
        Some(Section::PromptSupplement)
    );
    assert_eq!(Section::parse("nope"), None);
    for section in Section::ALL {
        assert_eq!(Section::parse(section.name()), Some(section));
        assert!(section.capability().ends_with(section.name()));
    }
}

#[test]
fn runtime_items_take_ranges_from_host_limits() {
    let items = Section::Runtime.items_in(&runtime_data(), false);
    let keys: Vec<&str> = items.iter().map(|item| item.key.as_str()).collect();
    assert_eq!(
        keys,
        [
            "harness_enabled",
            "lite_granular_todos_enabled",
            "max_iterations",
            "subagent_max_concurrency"
        ]
    );
    assert_eq!(items[0].edit, Edit::Toggle);
    assert_eq!(items[1].edit, Edit::Toggle);
    assert_eq!(
        items[2].edit,
        Edit::Count {
            min: Some(0),
            max: Some(999)
        }
    );
    assert_eq!(items[2].value, json!(50));
    assert_eq!(items[3].value, Value::Null);
    // 老宿主没报 limits：不提示范围，交给宿主查。
    let bare = Section::Runtime.items_in(&json!({"max_iterations": 5}), false);
    assert_eq!(
        bare[2].edit,
        Edit::Count {
            min: None,
            max: None
        }
    );
}

#[test]
fn toggle_sends_partial_update_with_base() {
    let mut panel = panel(Section::Runtime, runtime_data());
    let request = call(panel.key(KeyCode::Enter));
    assert_eq!(request.method, m::RUNTIME_SET);
    assert_eq!(request.then, Then::Apply);
    assert_eq!(
        request.params,
        json!({"harness_enabled": true, "base": {"harness_enabled": false}})
    );
    // 空格同样翻转。
    let request = call(panel.key(KeyCode::Char(' ')));
    assert_eq!(request.params["harness_enabled"], json!(true));
}

#[test]
fn count_form_rejects_non_numbers_and_sends_number_with_base() {
    let mut panel = panel(Section::Runtime, runtime_data());
    assert!(stays(panel.key(KeyCode::Down)));
    assert!(stays(panel.key(KeyCode::Down)));
    assert!(stays(panel.key(KeyCode::Enter)));
    assert!(panel.form.is_some());
    // 初值是当前值 50：删掉两位，输入非数字。
    assert!(stays(panel.key(KeyCode::Backspace)));
    assert!(stays(panel.key(KeyCode::Backspace)));
    type_text(&mut panel, "x");
    assert!(stays(panel.key(KeyCode::Enter)));
    assert!(panel.form.is_none());
    assert_eq!(
        panel.banner.as_ref().map(|(_, tone)| *tone),
        Some(Tone::Danger)
    );

    assert!(stays(panel.key(KeyCode::Enter)));
    assert!(stays(panel.key(KeyCode::Backspace)));
    assert!(stays(panel.key(KeyCode::Backspace)));
    type_text(&mut panel, "7");
    let request = call(panel.key(KeyCode::Enter));
    assert_eq!(
        request.params,
        json!({"max_iterations": 7, "base": {"max_iterations": 50}})
    );
    assert!(panel.banner.is_none());
}

#[test]
fn prompt_enter_hands_content_to_editor_and_sends_trimmed_result() {
    let mut panel = panel(Section::PromptSupplement, prompt_data());
    let Action::Edit(edit) = panel.key(KeyCode::Enter) else {
        panic!("expected the external editor");
    };
    assert_eq!(edit.initial, "hi");
    assert_eq!(edit.extension, ".md");
    let request = call(panel.edited(Some("  new text \n".to_owned())));
    assert_eq!(request.method, m::PROMPT_SUPPLEMENT_SET);
    assert_eq!(
        request.params,
        json!({
            "pipeline": "agent",
            "content": "new text",
            "enabled": true,
            "base": {"content": "hi", "enabled": true},
        })
    );
    // 编辑器没改或出错：不发。
    assert!(matches!(panel.key(KeyCode::Enter), Action::Edit(_)));
    assert!(stays(panel.edited(None)));
    // 没在编辑时回来的结果不认。
    assert!(stays(panel.edited(Some("late".to_owned()))));
}

#[test]
fn prompt_space_toggles_and_d_asks_before_clearing() {
    let mut panel = panel(Section::PromptSupplement, prompt_data());
    let request = call(panel.key(KeyCode::Char(' ')));
    assert_eq!(request.params["enabled"], json!(false));
    assert_eq!(request.params["content"], json!("hi"));

    assert!(stays(panel.key(KeyCode::Char('d'))));
    assert!(panel.confirm.is_some());
    assert!(stays(panel.key(KeyCode::Esc)));
    assert!(panel.confirm.is_none());

    assert!(stays(panel.key(KeyCode::Char('d'))));
    let request = call(panel.key(KeyCode::Enter));
    assert_eq!(request.params["content"], json!(""));
    assert_eq!(request.params["pipeline"], json!("agent"));

    // 还没写过的管线：只能用编辑器新写，空格、D 不动。
    assert!(stays(panel.key(KeyCode::Down)));
    assert!(stays(panel.key(KeyCode::Char(' '))));
    assert!(stays(panel.key(KeyCode::Char('d'))));
    assert!(panel.confirm.is_none());
    let Action::Edit(edit) = panel.key(KeyCode::Enter) else {
        panic!("expected the external editor");
    };
    assert_eq!(edit.initial, "");
    let request = call(panel.edited(Some("fresh".to_owned())));
    assert_eq!(request.params["base"], Value::Null);
    assert_eq!(request.params["enabled"], json!(true));
}

#[test]
fn stale_refusal_refreshes_with_host_current_value() {
    let mut panel = panel(Section::Runtime, runtime_data());
    let _ = call(panel.key(KeyCode::Enter));
    let mut current = runtime_data();
    current["harness_enabled"] = json!(true);
    panel.refuse(&RemoteError {
        code: codes::STALE.to_owned(),
        extra: Box::new(json!({"current": current.clone()})),
        ..RemoteError::default()
    });
    assert_eq!(panel.data, current);
    assert_eq!(
        panel.banner.as_ref().map(|(_, tone)| *tone),
        Some(Tone::Warning)
    );
    // 在新值上再翻：base 是刚拿到的值。
    let request = call(panel.key(KeyCode::Enter));
    assert_eq!(request.params["base"]["harness_enabled"], json!(true));
}

#[test]
fn confirm_required_shows_changes_and_resends_with_confirm() {
    let mut panel = panel(Section::Runtime, runtime_data());
    let sent = call(panel.key(KeyCode::Enter)).params;
    panel.refuse(&RemoteError {
        code: CONFIRM_REQUIRED.to_owned(),
        extra: Box::new(json!({"changes": [
            {"field": "harness_enabled", "from": false, "to": true},
        ]})),
        ..RemoteError::default()
    });
    let confirm = panel.confirm.as_ref().map(|confirm| confirm.lines.len());
    assert_eq!(confirm, Some(2));
    let request = call(panel.key(KeyCode::Char('y')));
    let mut expected = sent;
    expected["confirm"] = json!(true);
    assert_eq!(request.params, expected);
    assert!(panel.confirm.is_none());
}

#[test]
fn other_refusals_go_to_the_banner() {
    let mut panel = panel(Section::Runtime, runtime_data());
    panel.refuse(&RemoteError {
        code: "TUI_BRIDGE_SETTINGS_OUT_OF_RANGE".to_owned(),
        message: "out of range".to_owned(),
        ..RemoteError::default()
    });
    assert_eq!(
        panel.banner,
        Some(("out of range".to_owned(), Tone::Danger))
    );
    assert!(panel.confirm.is_none());
}

#[test]
fn settings_changed_reloads_only_when_idle_on_same_section() {
    let mut panel = panel(Section::Runtime, runtime_data());
    assert!(panel.settings_changed(Section::Runtime.name()));
    assert!(!panel.settings_changed(Section::PromptSupplement.name()));
    assert!(panel.banner.is_none());
    assert!(stays(panel.key(KeyCode::Down)));
    assert!(stays(panel.key(KeyCode::Down)));
    assert!(stays(panel.key(KeyCode::Enter)));
    assert!(!panel.settings_changed(Section::Runtime.name()));
    assert_eq!(
        panel.banner.as_ref().map(|(_, tone)| *tone),
        Some(Tone::Muted)
    );
}

#[test]
fn accept_replaces_data_and_view_lists_every_item() {
    let mut panel = panel(Section::Runtime, json!({}));
    let mut written = runtime_data();
    written["max_iterations"] = json!(80);
    panel.accept(&written);
    assert_eq!(panel.data, written);
    let view = panel.view(GlyphSet::Full.glyphs());
    assert_eq!(view.rows.len(), 4);
    assert_eq!(view.cursor, Some(0));
    assert!(view.tabs.is_empty());
    assert!(view.footer.is_empty());
    assert!(!view.hints.is_empty());

    let empty = SettingsPanel::new(Section::PromptSupplement);
    let view = empty.view(GlyphSet::Full.glyphs());
    assert!(view.rows.is_empty());
    assert_eq!(view.cursor, None);
}

#[test]
fn load_failure_shows_banner_and_keeps_keys_safe() {
    let mut panel = SettingsPanel::new(Section::Runtime);
    let loads = panel.loads();
    assert_eq!(loads.len(), 1);
    assert_eq!(loads[0].method, m::RUNTIME_GET);
    panel.fill(Err("offline".to_owned()));
    assert_eq!(panel.banner, Some(("offline".to_owned(), Tone::Danger)));
    // 没数据也能按键：开关按 false 翻成 true，base 是 null。
    let request = call(panel.key(KeyCode::Enter));
    assert_eq!(request.params["base"]["harness_enabled"], Value::Null);
    assert!(matches!(panel.key(KeyCode::Esc), Action::Close));
}
