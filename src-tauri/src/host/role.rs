//! 本进程的宿主角色（方案 C 第 2 步）：图形版 `agent-desktop`（含 `--headless`、终端版内嵌宿主），
//! 还是纯终端宿主 `stabledge-host`。
//!
//! 只在进程入口设一次（[`mark_terminal_host`]），没设就是图形版。只有少数行为按角色分：
//! `host.shutdown` 只有纯终端宿主接（图形版回 `TUI_BRIDGE_UNSUPPORTED`）。

use std::sync::OnceLock;

/// 宿主角色。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeRole {
    /// `agent-desktop` 这个二进制（tauri 宿主）。
    Gui,
    /// 纯终端宿主 `stabledge-host`（`host::headless`）。
    TerminalHost,
}

static ROLE: OnceLock<RuntimeRole> = OnceLock::new();

/// `stabledge-host` 入口最先调；重复调用不改。
pub fn mark_terminal_host() {
    let _ = ROLE.set(RuntimeRole::TerminalHost);
}

/// 当前角色；没标过就是图形版。
pub fn current() -> RuntimeRole {
    ROLE.get().copied().unwrap_or(RuntimeRole::Gui)
}

/// 本进程是不是纯终端宿主。
pub fn is_terminal_host() -> bool {
    current() == RuntimeRole::TerminalHost
}
