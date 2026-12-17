//! Terminal 默认 shell 解析：把"系统设置（UI 偏好）"接到 agent / 网关路径。
//!
//! 用户在「设置 > 系统与插件 > 默认终端」里配置的「默认终端 shell」与各 shell 的 command line
//! 落在 `ui_prefs.db` 的 `preferences` 表（见 `commands::ui_preferences`）。
//! 前端用户手动新建终端会把这些值显式传给 Tauri 命令；而 agent 经 Security
//! Gateway 创建 session 时拿不到前端状态，需要在宿主侧**直接读同一张表**作为
//! 默认回退——本模块即此单点。
//!
//! 键名必须与前端 `src/shared/prefs/terminalPrefs.ts` 一一对齐。

use super::types::TerminalShellKind;
use std::path::Path;

/// 默认终端 shell（`power_shell` / `cmd`）。
pub const PREF_KEY_DEFAULT_SHELL: &str = "terminal.shell.defaultKind";
/// PowerShell 启动 command line。
pub const PREF_KEY_POWERSHELL_COMMAND_LINE: &str = "terminal.shell.powerShellCommandLine";
/// CMD 启动 command line。
pub const PREF_KEY_CMD_COMMAND_LINE: &str = "terminal.shell.cmdCommandLine";

/// 解析"本次该用哪个 shell + 哪条 command line"。
///
/// 优先级：`requested`（agent 显式指定）> 系统设置默认 > 平台默认。command line
/// 取该 shell 在系统设置里的配置（空则 `None`，由 manager 回退内置默认）。
///
/// 非 Windows 平台一律回落 Bash 并忽略 command line——设置项语义只面向 Windows，
/// 避免在 Linux/macOS 上误起不存在的 powershell/cmd。
pub fn resolve_shell(
    user_root: &Path,
    requested: Option<TerminalShellKind>,
) -> (TerminalShellKind, Option<String>) {
    if !cfg!(target_os = "windows") {
        return (TerminalShellKind::Bash, None);
    }

    let kind = requested
        .or_else(|| {
            crate::commands::ui_preferences::read_preference(user_root, PREF_KEY_DEFAULT_SHELL)
                .as_deref()
                .and_then(TerminalShellKind::from_pref_str)
        })
        .unwrap_or_else(TerminalShellKind::default_for_platform);

    let command_line = match kind {
        TerminalShellKind::PowerShell => crate::commands::ui_preferences::read_preference(
            user_root,
            PREF_KEY_POWERSHELL_COMMAND_LINE,
        ),
        TerminalShellKind::Cmd => {
            crate::commands::ui_preferences::read_preference(user_root, PREF_KEY_CMD_COMMAND_LINE)
        }
        TerminalShellKind::Bash => None,
    }
    .filter(|s| !s.trim().is_empty());

    (kind, command_line)
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};
    use tempfile::tempdir;

    fn write_pref(user_root: &std::path::Path, key: &str, value: &str) {
        let conn = Connection::open(user_root.join("ui_prefs.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO preferences (key, value) VALUES (?1, ?2)",
            params![key, value],
        )
        .unwrap();
    }

    #[test]
    fn requested_shell_overrides_settings_default() {
        let dir = tempdir().unwrap();
        write_pref(dir.path(), PREF_KEY_DEFAULT_SHELL, "power_shell");
        let (kind, _) = resolve_shell(dir.path(), Some(TerminalShellKind::Cmd));
        assert_eq!(kind, TerminalShellKind::Cmd);
    }

    #[test]
    fn settings_default_used_when_not_requested() {
        let dir = tempdir().unwrap();
        write_pref(dir.path(), PREF_KEY_DEFAULT_SHELL, "cmd");
        write_pref(dir.path(), PREF_KEY_CMD_COMMAND_LINE, "cmd.exe /K echo hi");
        let (kind, cmdline) = resolve_shell(dir.path(), None);
        assert_eq!(kind, TerminalShellKind::Cmd);
        assert_eq!(cmdline.as_deref(), Some("cmd.exe /K echo hi"));
    }

    #[test]
    fn falls_back_to_powershell_without_any_pref() {
        let dir = tempdir().unwrap();
        let (kind, cmdline) = resolve_shell(dir.path(), None);
        assert_eq!(kind, TerminalShellKind::PowerShell);
        assert!(cmdline.is_none());
    }
}
