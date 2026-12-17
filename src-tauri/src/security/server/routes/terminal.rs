//! `/secure/terminal/*` 路由：agent 对**自己**创建的常驻 session 的
//! read / wait / write / kill。
//!
//! 这些路由的 actor 恒为 [`TerminalOwner::Agent`]：manager 据此拒绝 agent
//! 操作用户创建的 session（权限边界见 `crate::terminal` manager）。唯一的例外是
//! write：专注模式下用户把自己的终端交给了某条对话时，该对话的写入放行。用户对
//! terminal 的操作走 Tauri command（`commands::terminal`），actor 为 User。

use super::super::{shell_policy, SecurityState};
use crate::security::error::SecurityError;
use crate::terminal::outcome::{ShellOutcome, WithOutcome};
use crate::terminal::{
    TerminalOwner, TerminalReadResult, TerminalSessionManager, TerminalWaitResult,
    TerminalWaitUntil,
};
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct TerminalReadRequest {
    shell_id: String,
    thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct TerminalWaitRequest {
    shell_id: String,
    thread_id: Option<String>,
    timeout: Option<u64>,
    pattern: Option<String>,
    from_cursor: Option<u64>,
    /// `"command_done"`：等常驻 shell 里的命令跑完；缺省或其它值按有新输出就返回。
    until: Option<String>,
    /// 新输出出现失败迹象时提前返回（sidecar 后台等待传；前台 wait 与 focus 不传）。
    #[serde(default)]
    wake_on_failure: bool,
}

const WAIT_UNTIL_COMMAND_DONE: &str = "command_done";

/// kill 的回执：原 `{"success": true}` 加 `outcome`（保留被杀前最后一条命令的退出码）。
#[derive(Serialize)]
pub(crate) struct KillResponse {
    success: bool,
    outcome: ShellOutcome,
}

#[derive(Deserialize)]
pub(crate) struct TerminalWriteRequest {
    shell_id: String,
    input: String,
    /// 发起写入的对话；用户开的终端只有在专注模式下交给了这条对话才写得进。
    #[serde(default)]
    thread_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct TerminalKillRequest {
    shell_id: String,
    thread_id: Option<String>,
}

pub(crate) async fn terminal_read(
    State(state): State<SecurityState>,
    Json(req): Json<TerminalReadRequest>,
) -> Result<Json<WithOutcome<TerminalReadResult>>, SecurityError> {
    state
        .terminal
        .ensure_agent_thread_access(&req.shell_id, req.thread_id.as_deref())
        .await?;
    let res = state.terminal.read(&req.shell_id).await?;
    let finished = state.terminal.finished_command(&req.shell_id).await;
    let outcome = ShellOutcome::from_read(res.status, res.exit_code, finished);
    Ok(Json(WithOutcome {
        result: res,
        outcome,
    }))
}

pub(crate) async fn terminal_wait(
    State(state): State<SecurityState>,
    Json(req): Json<TerminalWaitRequest>,
) -> Result<Json<WithOutcome<TerminalWaitResult>>, SecurityError> {
    state
        .terminal
        .ensure_agent_thread_access(&req.shell_id, req.thread_id.as_deref())
        .await?;
    let timeout = req
        .timeout
        .unwrap_or(crate::terminal::constants::WAIT_DEFAULT_TIMEOUT_SECS);
    let until = if req.until.as_deref() == Some(WAIT_UNTIL_COMMAND_DONE) {
        TerminalWaitUntil::CommandDone
    } else {
        TerminalWaitUntil::Output
    };
    let res = state
        .terminal
        .wait_watching(
            &req.shell_id,
            timeout,
            req.pattern.as_deref(),
            req.from_cursor.unwrap_or(0),
            until,
            req.wake_on_failure,
        )
        .await?;
    // 折叠 / cd 标注不在 specta 类型里：等完再查一次，from_wait 只在是同一个码时采信。
    let last = state.terminal.finished_command(&req.shell_id).await;
    let outcome = ShellOutcome::from_wait(&res, req.pattern.as_deref(), timeout, last);
    Ok(Json(WithOutcome {
        result: res,
        outcome,
    }))
}

pub(crate) async fn terminal_write(
    State(state): State<SecurityState>,
    Json(req): Json<TerminalWriteRequest>,
) -> Result<Json<serde_json::Value>, SecurityError> {
    let thread = req.thread_id.as_deref();
    write_guarded(
        state.user_root(),
        &state.terminal,
        &req.shell_id,
        &req.input,
        thread,
    )
    .await?;
    Ok(Json(serde_json::json!({ "success": true })))
}

/// [`terminal_write`] 的校验与写入，单测直接调它（不需要整套 `SecurityState`）。
pub(crate) async fn write_guarded(
    user_root: std::path::PathBuf,
    terminal: &TerminalSessionManager,
    shell_id: &str,
    input: &str,
    thread_id: Option<&str>,
) -> Result<(), SecurityError> {
    if shell_policy::contains_project_instruction_path(input) {
        return Err(SecurityError::Unauthorized(
            shell_policy::RULE_PROPOSAL_BYPASS_ERROR.to_string(),
        ));
    }
    // 0.4.7 P3 §3.2：写进常驻终端的命令同样按程序名拦带本人身份的 CLI（外部会话一律拒）。
    let thread = thread_id.map(str::to_owned);
    crate::cli::identity_gate::guard_command(user_root.clone(), thread, input).await?;
    // 受任务约束的会话不许写任何终端（含专注模式交来的用户终端）：写进去的命令不会再逐条分档。
    // 外部任务执行封顶（Q315）：no_exec 下不写终端（含缺 thread 且本机有外部任务时）。
    let (origin, category) = (
        crate::issues::exec_cap::ExecOrigin::Agent,
        crate::issues::exec_cap::ExecCategory::TerminalWrite,
    );
    let thread = thread_id.map(str::to_owned);
    crate::issues::exec_cap::guard(user_root.clone(), thread, origin, category)
        .await
        .map_err(|denied| SecurityError::Unauthorized(denied.message))?;
    let action = crate::issues::terminal_gate::TerminalAction::Write;
    crate::issues::terminal_gate::guard(user_root, thread_id.map(str::to_owned), action)
        .await
        .map_err(SecurityError::Unauthorized)?;
    terminal
        .ensure_agent_thread_access(shell_id, thread_id)
        .await?;
    terminal.write_for_agent(shell_id, input, thread_id).await
}

pub(crate) async fn terminal_kill(
    State(state): State<SecurityState>,
    Json(req): Json<TerminalKillRequest>,
) -> Result<Json<KillResponse>, SecurityError> {
    state
        .terminal
        .ensure_agent_thread_access(&req.shell_id, req.thread_id.as_deref())
        .await?;
    let last_command = state.terminal.finished_command(&req.shell_id).await;
    state
        .terminal
        .kill(&req.shell_id, TerminalOwner::Agent)
        .await?;
    Ok(Json(KillResponse {
        success: true,
        outcome: ShellOutcome::killed(last_command),
    }))
}
