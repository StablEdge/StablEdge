//! `guard.rs` 里输入框截图框选窗口（`screenshot-overlay-*`，`screenshot` 模块）那部分规则。
//!
//! 框选窗口加载应用前端、没有 capability，只放行 [`SCREENSHOT_OVERLAY_WINDOW_COMMANDS`]：
//! 本屏会话的握手 / 取帧 / 就绪 / 拉框 / 提交 / 取消，以及主题 / 语言 / 偏好只读与日志。
//! 反过来 `screenshot_overlay_*` 只给框选窗口调：宿主按调用方 label 认会话与屏号，
//! 别的窗口能调就能替用户提交一张伪造的截图。

use crate::ipc::constants::windows::is_screenshot_overlay_window;

/// 框选窗口专用命令的公共前缀。
const OVERLAY_COMMAND_PREFIX: &str = "screenshot_overlay_";

/// 截图框选窗口可调用的全部命令。
///
/// 不含 `window_close` 等窗口外壳命令：关窗、显示、定位都由宿主按会话统一做。
pub(crate) const SCREENSHOT_OVERLAY_WINDOW_COMMANDS: &[&str] = &[
    // 本屏会话：宿主按调用方 label 认会话与屏号
    "screenshot_overlay_bootstrap",
    "screenshot_overlay_frame",
    "screenshot_overlay_ready",
    "screenshot_overlay_claim",
    "screenshot_overlay_commit",
    "screenshot_overlay_cancel",
    // 主题 / 语言 / 偏好只读与日志
    "window_get_system_theme",
    "app_get_system_locale",
    "ui_pref_get",
    "ui_pref_list",
    "ui_font_load",
    "ui_theme_load",
    "ui_theme_asset_read",
    "app_frontend_log",
    "app_dev_log",
];

/// 截图规则能裁定时给出结论：框选窗口只放行白名单；`screenshot_overlay_*` 只给框选窗口。
/// 与截图无关的调用返回 `None`，交给其余规则。
pub(super) fn verdict(label: &str, command: &str) -> Option<bool> {
    if is_screenshot_overlay_window(label) {
        return Some(SCREENSHOT_OVERLAY_WINDOW_COMMANDS.contains(&command));
    }
    if command.starts_with(OVERLAY_COMMAND_PREFIX) {
        return Some(false);
    }
    None
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::super::{allows, FOCUS_PICKER_WINDOW_COMMANDS, SURFACE_ONLY_COMMANDS};
    use super::*;
    use crate::ipc::constants::windows::SCREENSHOT_OVERLAY_WINDOW_PREFIX;

    const OVERLAY_LABEL: &str = "screenshot-overlay-0123456789abcdef-0";
    const SURFACE_SCREENSHOT_COMMANDS: &[&str] = &[
        "screenshot_settings_get",
        "screenshot_settings_set",
        "screenshot_hotkey_suspend",
        "screenshot_start",
        "screenshot_result_take",
    ];

    fn overlay_session_commands() -> impl Iterator<Item = &'static &'static str> {
        SCREENSHOT_OVERLAY_WINDOW_COMMANDS
            .iter()
            .filter(|command| command.starts_with(OVERLAY_COMMAND_PREFIX))
    }

    #[test]
    fn overlay_window_allows_its_whitelist() {
        for command in SCREENSHOT_OVERLAY_WINDOW_COMMANDS {
            assert!(allows(OVERLAY_LABEL, command), "{command}");
        }
    }

    /// 白名单外的命令（读文件、终端、窗口外壳、凭据、别的小窗的命令）一律拒绝。
    #[test]
    fn overlay_window_denies_everything_else() {
        for command in [
            "fs_read_file",
            "terminal_list",
            "window_close",
            "window_set_backdrop",
            "auth_get_scope_token",
            "focus_pick_submit",
            "focus_preview",
            "plugin_window_open",
            "nonexistent_command",
        ] {
            assert!(!allows(OVERLAY_LABEL, command), "{command}");
        }
    }

    /// 框选窗口不能自己开截图、取结果、改快捷键（这些只给应用界面）。
    #[test]
    fn overlay_window_cannot_call_surface_only_commands() {
        for command in SURFACE_ONLY_COMMANDS {
            assert!(!allows(OVERLAY_LABEL, command), "{command}");
        }
    }

    #[test]
    fn app_surfaces_may_drive_screenshots_but_not_overlay_steps() {
        for label in ["main", "workspace-1-2"] {
            for command in SURFACE_SCREENSHOT_COMMANDS {
                assert!(allows(label, command), "{label} {command}");
            }
            for command in overlay_session_commands() {
                assert!(!allows(label, command), "{label} {command}");
            }
        }
    }

    /// 插件窗口、网页子 WebView、专注选择小窗、以后新增的别的窗口都不能截图，也不能代替框选窗口提交。
    #[test]
    fn other_windows_cannot_call_screenshot_commands() {
        for label in [
            "plugin-window-1-2",
            "plugin-web-1-2",
            "browser-tab-g1-x",
            "browser-cookie-g1-x",
            "focus-picker-0123",
            "island",
        ] {
            for command in SURFACE_SCREENSHOT_COMMANDS
                .iter()
                .chain(overlay_session_commands())
            {
                assert!(!allows(label, command), "{label} {command}");
            }
        }
    }

    #[test]
    fn surface_commands_are_registered_in_the_surface_list() {
        for command in SURFACE_SCREENSHOT_COMMANDS {
            assert!(SURFACE_ONLY_COMMANDS.contains(command), "{command}");
        }
    }

    #[test]
    fn overlay_whitelist_has_no_duplicates_and_no_surface_overlap() {
        let unique: HashSet<_> = SCREENSHOT_OVERLAY_WINDOW_COMMANDS.iter().collect();
        assert_eq!(unique.len(), SCREENSHOT_OVERLAY_WINDOW_COMMANDS.len());
        for command in SCREENSHOT_OVERLAY_WINDOW_COMMANDS {
            assert!(!SURFACE_ONLY_COMMANDS.contains(command), "{command}");
        }
        for command in overlay_session_commands() {
            assert!(!FOCUS_PICKER_WINDOW_COMMANDS.contains(command), "{command}");
        }
        assert_eq!(overlay_session_commands().count(), 6);
    }

    /// 前缀判定只认完整前缀。
    #[test]
    fn overlay_prefix_boundaries() {
        assert!(OVERLAY_LABEL.starts_with(SCREENSHOT_OVERLAY_WINDOW_PREFIX));
        for label in [
            "screenshot-overlay",
            "screenshot-1",
            "main",
            "workspace-1-2",
            "",
        ] {
            assert!(!is_screenshot_overlay_window(label), "{label}");
        }
        assert_eq!(verdict("main", "terminal_list"), None);
    }
}
