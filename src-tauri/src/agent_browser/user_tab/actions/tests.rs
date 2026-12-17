//! 用户标签写动作的纯函数单测（不需要真实 WebView）。

use super::*;

#[test]
fn click_point_requires_found_and_hit() {
    assert_eq!(
        click_point(&json!({"found": true, "hit": true, "x": 10.5, "y": 20.0})),
        Some((10.5, 20.0))
    );
    // 命中测试没过（zoom 口径不一致 / 被遮挡）→ 走 DOM click。
    assert_eq!(
        click_point(&json!({"found": true, "hit": false, "x": 1, "y": 2})),
        None
    );
    assert_eq!(click_point(&json!({"found": false})), None);
    assert!(!found(&Value::Null));
}

#[test]
fn mouse_params_match_cdp_shape() {
    let moved = mouse_params("mouseMoved", 1.0, 2.0);
    assert_eq!(moved["button"], "none");
    let pressed = mouse_params("mousePressed", 1.0, 2.0);
    assert_eq!(pressed["button"], "left");
    assert_eq!(pressed["clickCount"], 1);
    assert_eq!(pressed["x"], 1.0);
}

/// 取 keyDown / rawKeyDown 与 keyUp 两条命令的参数。
fn down_up(key: &str) -> (Value, Value) {
    let commands = key_params(key).unwrap();
    assert_eq!(commands.len(), 2, "{key:?}");
    (commands[0].params.clone(), commands[1].params.clone())
}

#[test]
fn key_params_enter_carries_text() {
    let (down, up) = down_up("Enter");
    assert_eq!(down["type"], "keyDown");
    assert_eq!(down["text"], "\r");
    assert_eq!(down["windowsVirtualKeyCode"], 13);
    assert_eq!(up["type"], "keyUp");
    assert!(up.get("text").is_none());
}

#[test]
fn key_params_named_without_text_is_raw_down() {
    let (down, _) = down_up("Tab");
    assert_eq!(down["type"], "rawKeyDown");
    assert!(down.get("text").is_none());
    let (down, _) = down_up("a");
    assert_eq!(down["type"], "keyDown");
    assert_eq!(down["text"], "a");
    assert_eq!(down["code"], "KeyA");
    assert_eq!(down["windowsVirtualKeyCode"], 65);
}

/// 用户标签与 agent 标签共用按键表：方向键走 rawKeyDown，中文走 insertText，未知键带码报错。
#[test]
fn key_params_share_edge_key_table() {
    let (down, _) = down_up("ArrowLeft");
    assert_eq!(down["type"], "rawKeyDown");
    assert_eq!(down["code"], "ArrowLeft");
    assert_eq!(down["windowsVirtualKeyCode"], 37);
    let insert = key_params("中").unwrap();
    assert_eq!(insert.len(), 1);
    assert_eq!(insert[0].method, CDP_INSERT_TEXT);
    assert_eq!(insert[0].params, json!({ "text": "中" }));
    let err = key_params("F13").unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Validation(m) if m.starts_with("BROWSER_KEY_UNSUPPORTED: ")),
        "{err:?}"
    );
}

#[test]
fn navigate_url_only_allows_web() {
    assert_eq!(
        navigate_url("example.com").unwrap().as_str(),
        "https://example.com/"
    );
    assert!(navigate_url("http://a.example/x").is_ok());
    for bad in ["file:///C:/x.html", "javascript://alert(1)", "data://x"] {
        assert!(
            matches!(navigate_url(bad), Err(AgentBrowserError::Validation(_))),
            "{bad}"
        );
    }
}

#[test]
fn element_missing_has_code() {
    let err = element_missing("#nope");
    assert!(
        matches!(err, AgentBrowserError::Validation(m) if m.starts_with("BROWSER_USER_ELEMENT_NOT_FOUND: ") && m.contains("#nope"))
    );
}

#[test]
fn step_keys_are_stable_wire_values() {
    let keys: Vec<_> = [
        UserAction::Click,
        UserAction::Type,
        UserAction::PressKey,
        UserAction::Js,
        UserAction::Navigate,
        UserAction::Scroll,
    ]
    .into_iter()
    .map(UserAction::step_key)
    .collect();
    assert_eq!(
        keys,
        ["click", "type", "press_key", "js", "navigate", "scroll"]
    );
    assert_eq!(
        UserWrite::PressKey { key: "Enter" }.action(),
        UserAction::PressKey
    );
}

/// 用户标签的 scroll：走写动作步骤（指示条文案 `scroll`），元素没找到用用户标签的错误码，找到则返回位置。
#[test]
fn scroll_maps_to_step_and_element_missing_code() {
    use crate::agent_browser::scroll::{ScrollOutcome, ScrollSpec};
    let spec = ScrollSpec::new(None, None, Some("#nope")).unwrap();
    assert_eq!(UserWrite::Scroll { spec }.action(), UserAction::Scroll);
    let missing = ScrollOutcome::from_value(&serde_json::json!({ "found": false }))
        .into_result(&spec, element_missing)
        .unwrap_err();
    assert!(
        matches!(&missing, AgentBrowserError::Validation(m) if m.starts_with("BROWSER_USER_ELEMENT_NOT_FOUND: ") && m.contains("#nope"))
    );
    let found =
        serde_json::json!({ "found": true, "moved": true, "container": "element", "y": 40 });
    let text = ScrollOutcome::from_value(&found)
        .into_result(&spec, element_missing)
        .unwrap();
    assert!(text.starts_with("元素已滚到 x=0, y=40"), "{text}");
}
