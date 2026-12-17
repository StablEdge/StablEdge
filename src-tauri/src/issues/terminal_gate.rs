//! 常驻终端守门：受任务约束的会话不许开常驻终端，也不许往任何终端写入。
//!
//! [`super::gate::guard_shell`] 只能对单次传进来的命令分档；常驻终端开出来以后，经
//! `/secure/terminal/write` 写进去的命令（例如 `git push`）不再逐条分档，等于绕过授权重校。
//! 所以会话一旦受任务约束，这两条路直接拒绝，目标终端是用户开的（专注模式交给对话）也一样。
//!
//! 「是否受约束」与越档重校完全同口径，复用 [`super::binding::bind`]：
//! - 请求没带 thread_id、本机没有 `issues.db`：不受约束，放行；
//! - 归属链查不清或任务库读不了：fail-closed，按受约束拒绝，返回对应的 `ISSUE_GATE_*`；
//! - 归属链上有 open 任务：受约束，以 [`ISSUE_TERMINAL_DENIED`] 拒绝。
//!
//! `script_path`（脚本内容看不到）由 [`super::indirect_gate::IndirectAction::ScriptPath`] 在受约束会话里整体拒绝。

use super::binding::{constraint_blocking, thread_of, Constraint};
use super::codes::ISSUE_TERMINAL_DENIED;
use std::path::{Path, PathBuf};

/// 被拦下的终端动作，拼进拒绝消息，方便前端与 Agent 区分。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalAction {
    /// `/secure/shell/execute` 的 persistent 模式（创建常驻终端）。
    Persistent,
    /// `/secure/terminal/write`。
    Write,
}

impl TerminalAction {
    pub fn as_str(self) -> &'static str {
        match self {
            TerminalAction::Persistent => ACTION_PERSISTENT,
            TerminalAction::Write => ACTION_WRITE,
        }
    }
}

const ACTION_PERSISTENT: &str = "persistent";
const ACTION_WRITE: &str = "write";

pub(crate) fn verdict(found: Constraint, action: TerminalAction) -> Result<(), String> {
    match found {
        Constraint::Free => Ok(()),
        Constraint::Unclear { code, why } => Err(denied(code, action, &why)),
        Constraint::Bound { issue_id } => Err(denied(
            ISSUE_TERMINAL_DENIED,
            action,
            &format!("会话受任务 {issue_id} 的授权约束"),
        )),
    }
}

fn denied(code: &str, action: TerminalAction, why: &str) -> String {
    tracing::warn!(
        code,
        action = action.as_str(),
        why,
        "issues terminal gate denied"
    );
    format!(
        "{code}: {why}，受任务约束的会话不能开常驻终端或向终端写入（{}），请改用 oneshot 执行，越档动作仍按任务授权重校",
        action.as_str()
    )
}

fn guard_blocking(user_root: &Path, thread: &str, action: TerminalAction) -> Result<(), String> {
    verdict(constraint_blocking(user_root, thread), action)
}

/// Gateway 路由用的异步入口。没有 thread 的调用不归任何任务，放行。
pub async fn guard(
    user_root: PathBuf,
    thread: Option<String>,
    action: TerminalAction,
) -> Result<(), String> {
    let Some(thread) = thread_of(thread) else {
        return Ok(());
    };
    tokio::task::spawn_blocking(move || guard_blocking(&user_root, &thread, action))
        .await
        .map_err(|e| format!("{ISSUE_TERMINAL_DENIED}: {e}"))?
}
