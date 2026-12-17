use serde_json::json;

use super::*;

#[test]
fn parse_shell_covers_show_kind_line_and_reset() {
    assert_eq!(parse_shell(""), Some(ShellArgs::Show));
    assert_eq!(parse_shell("  "), Some(ShellArgs::Show));
    assert_eq!(parse_shell("cmd"), Some(ShellArgs::Kind(kinds::CMD)));
    assert_eq!(
        parse_shell("powershell"),
        Some(ShellArgs::Kind(kinds::POWER_SHELL))
    );
    assert_eq!(
        parse_shell("power_shell reset"),
        Some(ShellArgs::Reset(kinds::POWER_SHELL))
    );
    // 命令行里的空格与参数原样保留。
    assert_eq!(
        parse_shell("cmd line cmd.exe /Q /K  echo hi"),
        Some(ShellArgs::Line {
            kind: kinds::CMD,
            line: "cmd.exe /Q /K  echo hi".to_owned()
        })
    );
}

#[test]
fn parse_shell_rejects_unknown_kinds_and_words() {
    assert_eq!(parse_shell("bash"), None);
    assert_eq!(parse_shell("cmd line"), None);
    assert_eq!(parse_shell("cmd reset now"), None);
    assert_eq!(parse_shell("cmd whatever"), None);
}

#[test]
fn params_follow_the_host_shape() {
    assert_eq!(shell_params(&ShellArgs::Show), None);
    assert_eq!(
        shell_params(&ShellArgs::Kind(kinds::CMD)),
        Some(json!({ "kind": "cmd" }))
    );
    assert_eq!(
        shell_params(&ShellArgs::Reset(kinds::POWER_SHELL)),
        Some(json!({ "command_lines": { "power_shell": "" } }))
    );
    assert_eq!(
        shell_params(&ShellArgs::Line {
            kind: kinds::CMD,
            line: "cmd /K".to_owned()
        }),
        Some(json!({ "command_lines": { "cmd": "cmd /K" } }))
    );
}

#[test]
fn shell_lines_show_kind_command_lines_and_usage() {
    let reply = json!({
        "kind": "cmd",
        "kinds": ["power_shell", "cmd"],
        "command_lines": { "power_shell": "powershell.exe -NoLogo -NoExit", "cmd": "cmd.exe /Q /K" },
        "editable": true,
    });
    let lines = shell_lines(&reply);
    assert_eq!(lines.len(), 4);
    assert!(lines[0].contains("cmd"));
    assert!(lines
        .iter()
        .any(|line| line.contains("powershell.exe -NoLogo -NoExit")));
    assert!(lines[3].contains("power_shell, cmd"));
}

#[test]
fn read_only_platform_shows_one_note() {
    let reply = json!({ "kind": "bash", "kinds": ["bash"], "editable": false });
    let lines = shell_lines(&reply);
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("bash"));
}

#[test]
fn parse_autostart_reads_on_off_and_show() {
    assert_eq!(parse_autostart(""), Some(None));
    assert_eq!(parse_autostart(" on "), Some(Some(true)));
    assert_eq!(parse_autostart("off"), Some(Some(false)));
    assert_eq!(parse_autostart("yes"), None);
    assert_eq!(parse_autostart("on now"), None);
}

#[test]
fn autostart_lines_show_state_and_the_exclusive_hint() {
    let off = autostart_lines(&json!({ "supported": true, "enabled": false, "scope": "host" }));
    // 状态一行 + 用法一行。
    assert_eq!(off.len(), 2);
    let on = autostart_lines(&json!({
        "supported": true, "enabled": true, "scope": "host",
        "other_enabled": false, "other_disabled": true,
    }));
    assert_eq!(on.len(), 3);
    assert_ne!(on[0], off[0]);
    let both = autostart_lines(&json!({
        "supported": true, "enabled": false, "other_enabled": true, "other_disabled": false,
    }));
    assert_eq!(both.len(), 3);
    // 关掉图形版那一项与「图形版还开着」是两句不同的提示。
    assert_ne!(on[1], both[1]);
}

#[test]
fn unsupported_platform_shows_one_line() {
    let lines = autostart_lines(&json!({ "supported": false, "enabled": false }));
    assert_eq!(lines.len(), 1);
}

#[test]
fn constants_match_the_host_literals() {
    assert_eq!(methods::DEFAULT_SHELL_GET, "settings.default_shell.get");
    assert_eq!(methods::DEFAULT_SHELL_SET, "settings.default_shell.set");
    assert_eq!(capabilities::DEFAULT_SHELL, "settings.default_shell");
    assert_eq!(methods::AUTOSTART_GET, "settings.autostart.get");
    assert_eq!(methods::AUTOSTART_SET, "settings.autostart.set");
    assert_eq!(capabilities::AUTOSTART, "settings.autostart");
}
