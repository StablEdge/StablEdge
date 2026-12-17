//! `/secure/shell/execute` 的返回体：本地与 SSH 远程（`shell_remote`）两条执行路径共用。

use crate::terminal::outcome::ShellOutcome;
use crate::terminal::TerminalStatus;
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct ShellExecResponse {
    /// 恒为 [`super::modes::ONESHOT`]，供 Python 工具层分流。
    pub(in crate::security::server::routes) mode: String,
    pub(in crate::security::server::routes) stdout: String,
    pub(in crate::security::server::routes) stderr: String,
    pub(in crate::security::server::routes) exit_code: i32,
    pub(in crate::security::server::routes) truncated: bool,
    /// 本地 oneshot 输出超限时的全文日志（terminal_log 下，Agent 可只读检索）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::security::server::routes) log_path: Option<String>,
    /// 超限时截断前的 stdout / stderr 字节数。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::security::server::routes) stdout_total_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::security::server::routes) stderr_total_bytes: Option<usize>,
    /// 怎么结束的（见 [`crate::terminal::outcome`]）。
    pub(in crate::security::server::routes) outcome: ShellOutcome,
}

/// `mode="persistent"` 的返回：常驻 session 句柄 + 初始输出。
#[derive(Serialize)]
pub(crate) struct ShellPersistentResponse {
    /// 恒为 [`super::modes::PERSISTENT`]。
    pub(in crate::security::server::routes) mode: String,
    pub(in crate::security::server::routes) shell_id: String,
    pub(in crate::security::server::routes) status: TerminalStatus,
    pub(in crate::security::server::routes) recent_output: String,
    pub(in crate::security::server::routes) log_path: String,
    /// 刚创建时恒为 still_running；创建时即已退出的会话按其终态。
    pub(in crate::security::server::routes) outcome: ShellOutcome,
}

/// oneshot / persistent 二选一的统一返回体（untagged：按字段形状分流）。
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum ShellExecOutcome {
    OneShot(ShellExecResponse),
    Persistent(ShellPersistentResponse),
}
