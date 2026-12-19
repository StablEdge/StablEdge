//! `guard.rs` 的单元测试（label × 命令矩阵），从 `guard.rs` 拆出以控制单文件行数。

use super::*;

#[test]
fn plugin_windows_only_reach_the_allowlist() {
    let label = "plugin-window-1-1";
    assert!(allows(label, "plugin_window_bootstrap"));
    assert!(allows(label, "plugin_workspace_kv_get"));
    assert!(allows(label, "window_start_dragging"));
    assert!(!allows(label, "window_set_backdrop"));
    assert!(allows(label, "ui_font_load"));
    assert!(allows(label, "graphics_capability_probe"));
    assert!(allows(label, "native_file_dialog_pick"));
    assert!(allows(label, "auth_get_active_identity"));
    assert!(allows(label, "plugin_surface_post_message"));
    assert!(allows(label, "plugin_window_reveal"));
    assert!(allows(label, "plugin_window_listen"));
    assert!(allows(label, "plugin_window_unlisten"));
    assert!(allows(label, "plugin_worker_lifecycle_replay"));
    assert!(!allows(label, "fs_read_file"));
    assert!(!allows(label, "thread_open_in_new_window"));
    assert!(!allows(label, "auth_apply_active_identity"));
    assert!(!allows(label, "plugin_window_list"));
    assert!(!allows(label, "plugin_window_yield_topmost"));
    assert!(!allows(label, "plugin_window_auth_gate"));
    assert!(!allows(label, "shell_execute"));
}

#[test]
fn plugin_web_views_reach_no_command_at_all() {
    let label = "plugin-web-1-1";
    for command in PLUGIN_WINDOW_SHELL_COMMANDS {
        assert!(!allows(label, command), "{command}");
    }
    assert!(!allows(label, "fs_read_file"));
    assert!(!allows(label, "plugin_window_reveal"));
    assert!(!allows(label, "plugin:event|listen"));
}

#[test]
fn other_windows_are_not_restricted() {
    assert!(allows("main", "fs_read_file"));
    assert!(allows("workspace-1-2", "plugin_window_list"));
}

/// 壁纸垫底只给主窗口 / 工作区窗口用；插件窗口与插件 Web 视图都拿不到，避免外观被改。
#[test]
fn backdrop_wallpaper_stays_out_of_plugin_windows() {
    let command = "window_backdrop_wallpaper";
    assert!(!PLUGIN_WINDOW_SHELL_COMMANDS.contains(&command));
    for label in ["plugin-window-1-1", "plugin-web-1-1", "browser-tab-g1-x"] {
        assert!(!allows(label, command), "{label}");
    }
    for label in ["main", "workspace-1-2"] {
        assert!(allows(label, command), "{label}");
    }
}

const UNTRUSTED_CHILD_LABELS: &[&str] = &[
    "browser-tab-g3-abc",
    "browser-tab-g0-agent-thread-x",
    "browser-cookie-g1-uuid",
    "browser-clear-g2-uuid",
];

#[test]
fn browser_child_webviews_reach_no_command_at_all() {
    for label in UNTRUSTED_CHILD_LABELS {
        for command in PLUGIN_WINDOW_SHELL_COMMANDS {
            assert!(!allows(label, command), "{label} {command}");
        }
        for command in [
            "fs_read_file",
            "terminal_create",
            "app_get_system_locale",
            "plugin:event|listen",
        ] {
            assert!(!allows(label, command), "{label} {command}");
        }
    }
}

#[test]
fn browser_child_prefix_matching_has_tight_boundaries() {
    for label in [
        "browser-tabx",
        "browser-tab",
        "mainbrowser-tab-",
        "xbrowser-cookie-g1",
        "browser-cookie-1-uuid",
        "browser-clear-1-uuid",
        "workspace-browser-tab-g1-x",
    ] {
        assert!(!is_untrusted_child_webview(label), "{label}");
    }
    assert!(allows("mainbrowser-tab-", "fs_read_file"));
    assert!(allows("workspace-browser-tab-g1-x", "terminal_create"));
    for label in UNTRUSTED_CHILD_LABELS {
        assert!(is_untrusted_child_webview(label), "{label}");
    }
}

#[test]
fn main_and_workspace_windows_keep_full_access() {
    for label in ["main", "workspace-1-2"] {
        assert!(allows(label, "fs_read_file"));
        assert!(allows(label, "terminal_create"));
        assert!(allows(label, "plugin:event|listen"));
    }
}

#[test]
fn allowlist_has_no_duplicates() {
    let mut names = PLUGIN_WINDOW_SHELL_COMMANDS.to_vec();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), PLUGIN_WINDOW_SHELL_COMMANDS.len());
}

#[test]
fn surface_only_commands_reject_every_non_surface_label() {
    for label in [
        "plugin-window-1-2",
        "plugin-web-x",
        "browser-tab-g1-x",
        "browser-cookie-g1-uuid",
        "island",
        "tray",
        "",
        "mainx",
        "Main",
        "xworkspace-1",
    ] {
        for command in SURFACE_ONLY_COMMANDS {
            assert!(!allows(label, command), "{label} {command}");
        }
    }
}

#[test]
fn surface_only_commands_allow_main_and_workspace() {
    for label in ["main", "workspace-1-2"] {
        for command in SURFACE_ONLY_COMMANDS {
            assert!(allows(label, command), "{label} {command}");
        }
    }
}

#[test]
fn forge_gh_import_is_surface_only() {
    assert!(SURFACE_ONLY_COMMANDS.contains(&"forge_gh_import"));
    for label in [
        "plugin-window-1-2",
        "plugin-web-x",
        "browser-tab-g1-x",
        "browser-cookie-g1-uuid",
        "browser-clear-g2-uuid",
        "island",
        "tray",
        "",
        "mainx",
        "Main",
        "xworkspace-1",
    ] {
        assert!(!allows(label, "forge_gh_import"), "{label}");
    }
    for label in ["main", "workspace-1-2"] {
        assert!(allows(label, "forge_gh_import"), "{label}");
    }
}

#[test]
fn forge_glab_import_is_surface_only() {
    let command = "forge_glab_import";
    assert!(SURFACE_ONLY_COMMANDS.contains(&command));
    assert!(allows("main", command));
    assert!(allows("workspace-1-2", command));
    assert!(!allows("plugin-window-1-2", command));
    assert!(!allows("plugin-web-x", command));
    assert!(!allows("island", command));
}

/// 连接与账号中心只剩只读总览：旧同步令牌的两条写命令已删（Q-159），名单里不该再留它的条目，
/// 插件窗口也够不到总览。
#[test]
fn connect_hub_has_no_surface_only_command() {
    let listed = SURFACE_ONLY_COMMANDS
        .iter()
        .any(|command| command.starts_with("connect_hub_"));
    assert!(!listed);
    assert!(allows("main", "connect_hub_overview"));
    assert!(!allows("plugin-window-1-2", "connect_hub_overview"));
}

const STUDIO_SURFACE_COMMANDS: &[&str] = &[
    "plugin_studio_preview_start",
    "plugin_studio_grant_open",
    "plugin_studio_dev_install",
];

#[test]
fn studio_preview_commands_are_surface_only() {
    for command in STUDIO_SURFACE_COMMANDS {
        assert!(SURFACE_ONLY_COMMANDS.contains(command), "{command}");
        for label in [
            "plugin-window-1-2",
            "plugin-window-3-1",
            "plugin-web-x",
            "plugin-web-1-1",
            "browser-tab-g1-x",
            "browser-tab-g0-agent-thread-x",
        ] {
            assert!(!allows(label, command), "{label} {command}");
        }
        for label in ["main", "workspace-1-2"] {
            assert!(allows(label, command), "{label} {command}");
        }
    }
}

#[test]
fn device_trust_relay_is_surface_only() {
    const COMMAND: &str = "credential_device_trust_op";
    assert!(SURFACE_ONLY_COMMANDS.contains(&COMMAND));
    for label in [
        "plugin-window-1-2",
        "plugin-web-x",
        "browser-tab-g1-x",
        "island",
        "",
    ] {
        assert!(!allows(label, COMMAND), "{label}");
    }
    for label in ["main", "workspace-1-2"] {
        assert!(allows(label, COMMAND), "{label}");
    }
}

#[test]
fn window_relay_invoke_is_for_plugin_windows_and_main_end_is_surface_only() {
    const INVOKE: &str = "plugin_window_relay_invoke";
    const MAIN_END: &str = "plugin_window_relay_main";
    assert!(PLUGIN_WINDOW_SHELL_COMMANDS.contains(&INVOKE));
    assert!(SURFACE_ONLY_COMMANDS.contains(&MAIN_END));
    assert!(allows("plugin-window-1-2", INVOKE));
    for label in ["plugin-web-x", "browser-tab-g1-x"] {
        assert!(!allows(label, INVOKE), "{label}");
    }
    for label in [
        "plugin-window-1-2",
        "plugin-web-x",
        "browser-tab-g1-x",
        "island",
        "",
    ] {
        assert!(!allows(label, MAIN_END), "{label}");
    }
    for label in ["main", "workspace-1-2"] {
        assert!(allows(label, MAIN_END), "{label}");
    }
}

#[test]
fn non_surface_commands_keep_previous_behavior() {
    assert!(allows("island", "fs_read_file"));
    assert!(allows("", "fs_read_file"));
    assert!(allows("plugin-window-1-2", "plugin_window_bootstrap"));
    assert!(!allows("plugin-window-1-2", "fs_read_file"));
    assert!(!allows("plugin-web-x", "fs_read_file"));
    assert!(!allows("browser-tab-g1-x", "fs_read_file"));
}

#[test]
fn surface_list_is_disjoint_from_plugin_shell_list_and_unique() {
    for command in SURFACE_ONLY_COMMANDS {
        assert!(!PLUGIN_WINDOW_SHELL_COMMANDS.contains(command), "{command}");
    }
    let mut names = SURFACE_ONLY_COMMANDS.to_vec();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), SURFACE_ONLY_COMMANDS.len());
}
