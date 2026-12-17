//! 专注模式盯应用内终端的宿主命令：开始盯一个终端、取最近几行给 agent、把终端临时交给
//! 专注对话的 agent 写入与收回。
//!
//! 盯梢本体在 [`crate::focus::terminal_watch`]，写入授权在 `crate::terminal` manager；
//! 叫停盯梢沿用 `focus_watch_stop`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::focus::terminal_watch::{self, TerminalTriggerRules, EXCERPT_DEFAULT_LINES};
use crate::security::redaction::redact_sensitive;
use crate::state::AppState;
use tauri::{AppHandle, State};

const FOCUS_TERMINAL_INVALID: &str = "FOCUS_TERMINAL_INVALID";
const FOCUS_TERMINAL_FAILED: &str = "FOCUS_TERMINAL_FAILED";

fn failed(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(FOCUS_TERMINAL_FAILED, error.to_string())
}

/// 开始盯一个终端，返回盯梢 id。命中发 `focus_terminal_trigger`，终端关了发 `focus_watch_stopped`。
#[tauri::command]
#[specta::specta]
pub async fn focus_terminal_watch_start(
    app: AppHandle,
    state: State<'_, AppState>,
    shell_id: String,
    rules: TerminalTriggerRules,
) -> CommandResult<String> {
    crate::commands::focus::ensure_tui_not_focusing()?;
    rules
        .validate()
        .map_err(|message| SerializableError::new(FOCUS_TERMINAL_INVALID, message))?;
    state.terminal.read(&shell_id).await.map_err(failed)?;
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    Ok(terminal_watch::start(
        state.terminal.clone(),
        shell_id,
        rules,
    ))
}

/// 终端最近几行（默认 60 行，已脱敏），附进专注轮次与终端卡片的缩略图。
#[tauri::command]
#[specta::specta]
pub async fn focus_terminal_excerpt(
    state: State<'_, AppState>,
    shell_id: String,
    max_lines: Option<u32>,
) -> CommandResult<String> {
    let read = state.terminal.read(&shell_id).await.map_err(failed)?;
    let lines = max_lines.map_or(EXCERPT_DEFAULT_LINES, |n| n as usize);
    Ok(redact_sensitive(terminal_watch::excerpt(
        &read.output,
        lines,
    )))
}

/// 把用户开的终端交给这条对话的 agent 写入，直到收回。任一终端登记失败就整体收回并报错。
#[tauri::command]
#[specta::specta]
pub async fn focus_terminal_grant(
    state: State<'_, AppState>,
    thread_id: String,
    shell_ids: Vec<String>,
) -> CommandResult<()> {
    for shell_id in &shell_ids {
        if let Err(error) = state.terminal.grant_agent_write(shell_id, &thread_id).await {
            state.terminal.revoke_agent_write_for_thread(&thread_id);
            return Err(failed(error));
        }
    }
    Ok(())
}

/// 收回这条对话名下的全部终端（结束专注时）。
#[tauri::command]
#[specta::specta]
pub fn focus_terminal_revoke(state: State<'_, AppState>, thread_id: String) -> CommandResult<()> {
    state.terminal.revoke_agent_write_for_thread(&thread_id);
    Ok(())
}

/// 收回单个终端（终端面板上的「收回」）。没登记过返回 `false`。
#[tauri::command]
#[specta::specta]
pub fn focus_terminal_revoke_shell(
    state: State<'_, AppState>,
    shell_id: String,
) -> CommandResult<bool> {
    Ok(state.terminal.revoke_agent_write(&shell_id))
}
