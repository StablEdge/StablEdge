//! `guard.rs` 的单元测试里应用内更新那几条命令的部分（`docs/安装器与更新方案.md` §5.5、§5.6），
//! 从 `guard_tests.rs` 拆出以控制单文件行数。

use super::*;

const UPDATE_STAGING_COMMANDS: &[&str] = &[
    "updates_background_download",
    "updates_staged_get",
    "updates_staged_install",
];

/// 应用内更新的三条命令只许应用界面调用；命令实现里再收到主窗口（`commands/update_staging.rs`）。
#[test]
fn update_staging_commands_are_surface_only() {
    for command in UPDATE_STAGING_COMMANDS {
        assert!(SURFACE_ONLY_COMMANDS.contains(command), "{command}");
        for label in [
            "plugin-window-1-2",
            "plugin-web-x",
            "browser-tab-g1-x",
            "island",
            "",
        ] {
            assert!(!allows(label, command), "{label} {command}");
        }
        assert!(allows("main", command), "{command}");
    }
}

/// Linux 应用内更新多出的两条（宿主查更新、读包类型和修订号）同样只许应用界面调用。
#[test]
fn linux_update_commands_are_surface_only() {
    for command in ["updates_check", "updates_package_identity"] {
        assert!(SURFACE_ONLY_COMMANDS.contains(&command), "{command}");
        for label in [
            "plugin-window-1-2",
            "plugin-web-x",
            "browser-tab-g1-x",
            "island",
            "",
        ] {
            assert!(!allows(label, command), "{label} {command}");
        }
        assert!(allows("main", command), "{command}");
    }
}

/// 守卫这一层只挡到「应用界面」；工作区窗口由命令实现里的主窗口校验再挡一次。
#[test]
fn update_exit_install_set_is_surface_only() {
    const COMMAND: &str = "update_exit_install_set";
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
