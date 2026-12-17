//! `mod.rs` 的单测（从文件内挪出，内容不变）。

use super::*;
use crate::ipc::constants::windows::is_plugin_window;

#[test]
fn limits_apply_per_plugin_and_globally() {
    assert!(!limit_reached(
        MAX_WINDOWS_PER_PLUGIN - 1,
        MAX_WINDOWS_GLOBAL - 1
    ));
    assert!(limit_reached(MAX_WINDOWS_PER_PLUGIN, 0));
    assert!(limit_reached(0, MAX_WINDOWS_GLOBAL));
}

#[test]
fn labels_are_plugin_windows_and_unique() {
    let first = next_label();
    let second = next_label();
    assert!(is_plugin_window(&first));
    assert_ne!(first, second);
    assert!(first
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
}

fn web_entry(plugin_id: &str) -> WindowEntry {
    let declared: crate::plugin::manifest::PluginWindowContribution =
        serde_json::from_value(serde_json::json!({
            "id": "docs",
            "title": "文档",
            "workspace": "main",
            "chrome": "system",
            "size": { "width": 800, "height": 600 },
            "content": {
                "kind": "web_allowlist",
                "url": "https://docs.example.com/",
                "allowed_origins": ["https://docs.example.com"]
            }
        }))
        .unwrap();
    let grants = spec::WindowGrants {
        always_on_top: false,
        hide_taskbar: false,
        transparent: false,
        position: false,
    };
    let caps = spec::PlatformCaps {
        transparency: false,
        rounded_corners: false,
    };
    WindowEntry {
        label: next_label(),
        handle: next_handle(),
        plugin_id: plugin_id.to_string(),
        window_id: "docs".to_string(),
        workspace_id: "main".to_string(),
        opener_label: "main".to_string(),
        scope_user_hash: "user".to_string(),
        session: None,
        web: Some(web::WebWindowState {
            kind: crate::plugin::manifest::PluginWindowWebKind::WebAllowlist,
        }),
        spec: spec::resolve(&declared, "Docs", grants, caps),
        layout_id: None,
        closing: None,
    }
}

/// 停用 / 撤权 / 卸载（`close_for_plugin`）与登出（`close_all`）都经 `mark_closing`
/// 选中窗口；网页窗口没有会话，也必须被选中并保留最初的关闭原因。
#[test]
fn web_windows_are_marked_for_plugin_and_global_cleanup() {
    let plugin_id = "test.web-cleanup";
    let entry = web_entry(plugin_id);
    let label = entry.label.clone();
    assert!(try_insert(entry));
    let marked = mark_closing(
        |item| item.plugin_id == plugin_id,
        PluginWindowCloseReason::Disabled,
    );
    assert_eq!(marked, vec![label.clone()]);
    let all = mark_closing(|_| true, PluginWindowCloseReason::Logout);
    assert!(all.contains(&label));
    let removed = remove(&label).expect("web window registered");
    assert_eq!(removed.closing, Some(PluginWindowCloseReason::Disabled));
    assert!(removed.session.is_none());
    assert!(removed.web.is_some());
}

#[test]
fn handles_do_not_reveal_labels() {
    let handle = next_handle();
    assert!(!handle.contains(PLUGIN_WINDOW_PREFIX));
    assert!(handle.len() >= 8);
}
