//! 插件窗口 capability 回归（Q140）：`plugin-window-*` 单独一份最小授权，不再继承
//! `default.json` 的 `core:default`（含 `core:event:allow-listen`，可收全部宿主事件）。
//!
//! 每条权限的来源：
//! - `dialog:allow-open`：iframe `files.open_file` → `pluginFilesDialog.ts` `pickFilePath`
//!   （`platform/dialog.ts` → `plugin:dialog|open`）；
//! - `dialog:allow-save`：iframe `files.export_blob` → `pluginFilesDialog.ts` `pickSaveFilePath`
//!   （`plugin:dialog|save`）。
//!
//! 事件订阅走 app 命令 `plugin_window_listen`（`listen_bridge`），窗口外壳（拖动 / 最小化 /
//! 关闭）走 `window_*` app 命令，都不经 ACL，由 invoke 守卫白名单约束。

use serde_json::Value;

const PLUGIN_WINDOW_CAPABILITY: &str = include_str!("../../../capabilities/plugin-window.json");
const DEFAULT_CAPABILITY: &str = include_str!("../../../capabilities/default.json");

const PLUGIN_WINDOW_PERMISSIONS: &[&str] = &["dialog:allow-open", "dialog:allow-save"];
const PLUGIN_WINDOW_WEBVIEWS: &[&str] = &["plugin-window-*"];
const DEFAULT_WEBVIEWS: &[&str] = &["main", "workspace-*"];

fn parse(raw: &str) -> Value {
    serde_json::from_str(raw).expect("capability json")
}

fn strings(value: &Value, key: &str) -> Vec<String> {
    value[key]
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| match item {
                    Value::String(text) => text.clone(),
                    other => other["identifier"].as_str().unwrap_or_default().to_owned(),
                })
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn plugin_window_capability_is_exactly_the_whitelist() {
    let cap = parse(PLUGIN_WINDOW_CAPABILITY);
    let mut permissions = strings(&cap, "permissions");
    permissions.sort_unstable();
    assert_eq!(permissions, PLUGIN_WINDOW_PERMISSIONS);
    assert_eq!(strings(&cap, "webviews"), PLUGIN_WINDOW_WEBVIEWS);
    assert!(
        cap.get("windows").is_none(),
        "只按 webview 授权，不用 windows"
    );
}

#[test]
fn plugin_window_capability_has_no_core_default_or_event_permissions() {
    let permissions = strings(&parse(PLUGIN_WINDOW_CAPABILITY), "permissions");
    for permission in &permissions {
        assert_ne!(permission, "core:default");
        assert!(!permission.starts_with("core:event"), "{permission}");
        assert!(!permission.starts_with("core:window"), "{permission}");
        assert!(!permission.starts_with("core:webview"), "{permission}");
        assert!(!permission.ends_with(":default"), "{permission}");
        assert!(!permission.contains('*'), "{permission}");
    }
}

#[test]
fn default_capability_no_longer_covers_plugin_or_child_webviews() {
    let cap = parse(DEFAULT_CAPABILITY);
    assert!(
        cap.get("windows").is_none(),
        "windows 会把权限漏给子 WebView"
    );
    assert_eq!(strings(&cap, "webviews"), DEFAULT_WEBVIEWS);
}

/// 与 Tauri 的 `glob::Pattern` 同口径（这里只需 `*` 后缀）：探测各类 webview 被哪份命中。
fn covers(pattern: &str, label: &str) -> bool {
    match pattern.strip_suffix('*') {
        Some(prefix) => label.starts_with(prefix),
        None => pattern == label,
    }
}

#[test]
fn each_webview_class_is_covered_by_the_intended_capability_only() {
    let default = strings(&parse(DEFAULT_CAPABILITY), "webviews");
    let plugin = strings(&parse(PLUGIN_WINDOW_CAPABILITY), "webviews");
    let hit = |list: &[String], label: &str| list.iter().any(|p| covers(p, label));

    for label in ["main", "workspace-1-2"] {
        assert!(hit(&default, label) && !hit(&plugin, label), "{label}");
    }
    assert!(hit(&plugin, "plugin-window-1-1") && !hit(&default, "plugin-window-1-1"));
    for label in [
        "plugin-web-1-1",
        "browser-tab-g1-x",
        "browser-tab-g0-agent-thread-x",
        "browser-cookie-g1-x",
        "browser-clear-g1-x",
    ] {
        assert!(!hit(&default, label) && !hit(&plugin, label), "{label}");
    }
}
