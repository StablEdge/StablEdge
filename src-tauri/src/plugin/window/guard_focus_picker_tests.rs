//! `guard.rs` 里终端版专注选择小窗（`focus-picker-*`）那部分的单元测试，
//! 从 `guard_tests.rs` 拆出以控制单文件行数。

use std::collections::HashSet;

use super::*;
use crate::ipc::constants::windows::FOCUS_PICKER_WINDOW_PREFIX;

const PICKER_LABEL: &str = "focus-picker-0123456789abcdef";
const PICK_COMMANDS: &[&str] = &[
    "focus_pick_bootstrap",
    "focus_pick_submit",
    "focus_pick_cancel",
];

#[test]
fn picker_window_allows_its_whitelist() {
    for command in FOCUS_PICKER_WINDOW_COMMANDS {
        assert!(allows(PICKER_LABEL, command), "{command}");
    }
}

/// 白名单外的命令（读文件、终端、背板、凭据、任意 app 命令）一律拒绝。
#[test]
fn picker_window_denies_everything_else() {
    for command in [
        "fs_read_file",
        "terminal_list",
        "terminal_write",
        "window_set_backdrop",
        "window_close",
        "focus_start",
        "focus_file_peek",
        "auth_get_scope_token",
        "plugin_window_open",
        "nonexistent_command",
    ] {
        assert!(!allows(PICKER_LABEL, command), "{command}");
    }
}

#[test]
fn picker_window_cannot_call_surface_only_commands() {
    for command in SURFACE_ONLY_COMMANDS {
        assert!(!allows(PICKER_LABEL, command), "{command}");
    }
}

/// 插件窗口与网页子 WebView 都不能代替小窗提交选择。
#[test]
fn other_restricted_webviews_cannot_call_pick_commands() {
    for command in PICK_COMMANDS {
        for label in [
            "plugin-window-1-2",
            "plugin-web-1-2",
            "browser-tab-g1-x",
            "browser-cookie-g1-x",
        ] {
            assert!(!allows(label, command), "{label} {command}");
        }
    }
}

#[test]
fn picker_whitelist_has_no_duplicates_and_no_surface_overlap() {
    let unique: HashSet<_> = FOCUS_PICKER_WINDOW_COMMANDS.iter().collect();
    assert_eq!(unique.len(), FOCUS_PICKER_WINDOW_COMMANDS.len());
    for command in FOCUS_PICKER_WINDOW_COMMANDS {
        assert!(!SURFACE_ONLY_COMMANDS.contains(command), "{command}");
    }
    assert!(!FOCUS_PICKER_WINDOW_COMMANDS.contains(&"window_set_backdrop"));
}

/// 前缀判定只认完整前缀；别的窗口不会被误收进小窗白名单。
#[test]
fn picker_prefix_boundaries() {
    assert!(PICKER_LABEL.starts_with(FOCUS_PICKER_WINDOW_PREFIX));
    assert!(is_focus_picker_window(PICKER_LABEL));
    for label in ["focus-picker", "focus-pick-1", "main", "workspace-1-2", ""] {
        assert!(!is_focus_picker_window(label), "{label}");
    }
    // 主窗口仍不受小窗白名单约束。
    assert!(allows("main", "terminal_list"));
}
