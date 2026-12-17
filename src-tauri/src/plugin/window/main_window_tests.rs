//! 主窗口判定用例表。逐条对应前端
//! `src/features/plugin-workspace/pluginLaunchWindow.test.ts` 里 `launchWindowIdFromManifest`
//! 的 `it.each` 表（同样的输入、同样的期望、同样的顺序）；改一边必须同步另一边。

use super::*;
use serde_json::{json, Value};

const WORKSPACE: &str = "float_ui";

fn window(id: &str, extra: Value) -> PluginWindowContribution {
    let mut value = json!({
        "id": id,
        "title": "t",
        "workspace": WORKSPACE,
        "size": { "width": 200, "height": 200 }
    });
    if let (Some(base), Some(extra)) = (value.as_object_mut(), extra.as_object()) {
        for (key, item) in extra {
            base.insert(key.clone(), item.clone());
        }
    }
    serde_json::from_value(value).expect("window fixture")
}

fn plain(id: &str) -> PluginWindowContribution {
    window(id, json!({}))
}

fn web_content() -> Value {
    json!({ "kind": "web_allowlist", "url": "https://a.example.com/" })
}

#[test]
fn main_window_rules_match_the_frontend_table() {
    let cases: Vec<(&str, Vec<PluginWindowContribution>, Option<&str>)> = vec![
        (
            "规则 1：launch=window 是主窗口",
            vec![window("a", json!({ "launch": "window" }))],
            Some("a"),
        ),
        (
            "规则 1：launch=window 压过排在前面的隐式候选",
            vec![plain("a"), window("b", json!({ "launch": "window" }))],
            Some("b"),
        ),
        (
            "规则 2：launch=panel 保留面板",
            vec![window("a", json!({ "launch": "panel" }))],
            None,
        ),
        (
            "规则 2：panel 压过隐式规则（其它窗口没写 launch 也不当主窗口）",
            vec![plain("a"), window("b", json!({ "launch": "panel" }))],
            None,
        ),
        (
            "规则 3：没写 launch 的单实例窗口是主窗口",
            vec![plain("a")],
            Some("a"),
        ),
        (
            "规则 3：显式 launch=workspace 等同缺省",
            vec![window("a", json!({ "launch": "workspace" }))],
            Some("a"),
        ),
        (
            "规则 3：显式 single_instance=true 同样算",
            vec![window("a", json!({ "single_instance": true }))],
            Some("a"),
        ),
        (
            "规则 3：多个候选取清单顺序第一个",
            vec![plain("a"), plain("b")],
            Some("a"),
        ),
        (
            "规则 3：跳过非单实例窗口，取下一个候选",
            vec![window("a", json!({ "single_instance": false })), plain("b")],
            Some("b"),
        ),
        (
            "规则 3：跳过带 content 的网页窗口，取下一个候选",
            vec![window("a", json!({ "content": web_content() })), plain("b")],
            Some("b"),
        ),
        (
            "规则 4：只有非单实例窗口时是普通面板",
            vec![window("a", json!({ "single_instance": false }))],
            None,
        ),
        (
            "规则 4：只有网页窗口时是普通面板",
            vec![window("a", json!({ "content": web_content() }))],
            None,
        ),
        (
            "规则 4：没有锚定本 workspace 的窗口",
            vec![window("a", json!({ "workspace": "other" }))],
            None,
        ),
        ("规则 4：没有窗口", vec![], None),
    ];
    for (name, windows, expected) in cases {
        assert_eq!(main_window_id(&windows, WORKSPACE), expected, "{name}");
    }
}

#[test]
fn only_windows_anchored_to_the_workspace_count() {
    let windows = vec![window("a", json!({ "launch": "window" }))];
    assert_eq!(main_window_id(&windows, "other"), None);
    assert_eq!(main_window_id(&[plain("a")], "other"), None);
}

#[test]
fn main_windows_lists_every_workspace_with_a_main_window_in_order() {
    let windows = vec![
        window("side_float", json!({ "workspace": "side" })),
        plain("main_float"),
        window("helper", json!({ "workspace": "side" })),
        window(
            "panel_only",
            json!({ "workspace": "panel_ws", "launch": "panel" }),
        ),
    ];
    assert_eq!(
        main_windows(&windows),
        vec![
            MainWindow {
                workspace_id: "side".to_string(),
                window_id: "side_float".to_string(),
            },
            MainWindow {
                workspace_id: WORKSPACE.to_string(),
                window_id: "main_float".to_string(),
            },
        ]
    );
    assert_eq!(main_window_ids(&windows), ["side_float", "main_float"]);
    assert!(has_main_window(&windows));
    assert!(is_main_window(&windows, &windows[0]));
    assert!(
        !is_main_window(&windows, &windows[2]),
        "同 workspace 第二个窗口不是主窗口"
    );
    assert!(!is_main_window(&windows, &windows[3]));
}

#[test]
fn panel_only_plugins_have_no_main_window() {
    let windows = vec![window("a", json!({ "launch": "panel" }))];
    assert!(!has_main_window(&windows));
    assert!(main_window_ids(&windows).is_empty());
    assert!(!has_main_window(&[]));
}
