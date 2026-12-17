//! `focus.pick`（弹宿主小窗选屏幕 / 窗口）与 `focus.terminals.list`（在终端版里勾终端）。
//! 选屏幕 / 窗口的实现在 `pick_screen.rs`，只在 `focus-screen` 特性下编译；没开时
//! （纯终端宿主）`focus.pick` 回 `TUI_BRIDGE_UNSUPPORTED`。

use serde_json::{json, Value};

use super::body;
use super::limits::{clip_chars, MAX_TERMINAL_LABEL_CHARS};
use crate::terminal::{TerminalSessionInfo, TerminalStatus};
use crate::tui_bridge::protocol::BridgeResult;

#[cfg(feature = "focus-screen")]
pub(super) use super::pick_screen::pick;

/// 没开 `focus-screen`：没有选择小窗。
#[cfg(not(feature = "focus-screen"))]
pub(super) async fn pick(_params: &Value) -> BridgeResult {
    Err(super::screen_unsupported())
}

/// 终端列表里的一项（只列在跑的）。纯函数。
pub(super) fn terminal_item(info: &TerminalSessionInfo) -> Value {
    json!({
        "shell_id": info.shell_id,
        "label": clip_chars(&body::terminal_label(info), MAX_TERMINAL_LABEL_CHARS),
        "kind": info.kind,
        "shell": info.shell,
        "owner": info.owner,
        "cwd": info.cwd,
        "command": info.command,
        "status": info.status,
    })
}

pub(super) async fn terminals_list() -> BridgeResult {
    let items: Vec<Value> = crate::host::app_state()
        .terminal
        .list()
        .await
        .iter()
        .filter(|info| info.status == TerminalStatus::Running)
        .map(terminal_item)
        .collect();
    Ok(Value::from(items))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::{TerminalKind, TerminalOwner, TerminalShellKind};

    #[test]
    fn terminal_items_carry_the_tab_title_and_wire_enums() {
        let info = TerminalSessionInfo {
            shell_id: "s1".into(),
            owner: TerminalOwner::User,
            thread_id: None,
            kind: TerminalKind::Local,
            shell: TerminalShellKind::PowerShell,
            status: TerminalStatus::Running,
            command: String::new(),
            cwd: "/srv/app".into(),
            created_at_ms: 0,
            exit_code: None,
            process_id: None,
            log_path: String::new(),
        };
        let item = terminal_item(&info);
        assert_eq!(item["shell_id"], "s1");
        assert_eq!(item["label"], "PowerShell app");
        assert_eq!(item["status"], "running");
        assert_eq!(item["shell"], json!(TerminalShellKind::PowerShell));
    }

    #[cfg(not(feature = "focus-screen"))]
    #[test]
    fn picking_screens_is_unsupported_without_focus_screen() {
        let error = crate::runtime::block_on(pick(&json!({}))).expect_err("unsupported");
        assert_eq!(error.code, crate::tui_bridge::protocol::codes::UNSUPPORTED);
    }
}
