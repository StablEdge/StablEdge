//! 专注模式盯日志文件的宿主命令：开始盯一个本机 / SSH 远端文件、读最后几行（试读与缩略图）。
//!
//! 盯梢本体在 [`crate::focus::file_watch`]；叫停沿用 `focus_watch_stop`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::focus::file_watch::{self, FileTriggerRules, FocusFileSource, PEEK_DEFAULT_LINES};
use crate::state::AppState;
use tauri::{AppHandle, State};

const FOCUS_FILE_INVALID: &str = "FOCUS_FILE_INVALID";
const FOCUS_FILE_FAILED: &str = "FOCUS_FILE_FAILED";

fn invalid(message: String) -> SerializableError {
    SerializableError::new(FOCUS_FILE_INVALID, message)
}

/// 开始盯一个文件，返回盯梢 id。先试读一次，读不了直接报错；之后命中与状态发
/// `focus_file_event`，被叫停发 `focus_watch_stopped`。
#[tauri::command]
#[specta::specta]
pub async fn focus_file_watch_start(
    app: AppHandle,
    state: State<'_, AppState>,
    source: FocusFileSource,
    rules: FileTriggerRules,
) -> CommandResult<String> {
    source.validate().map_err(invalid)?;
    rules.validate().map_err(invalid)?;
    file_watch::peek(&state.remote, &source, 1)
        .await
        .map_err(|message| SerializableError::new(FOCUS_FILE_FAILED, message))?;
    Ok(file_watch::start(app, state.remote.clone(), source, rules))
}

/// 文件最后几行（默认 6 行，已脱敏）。
#[tauri::command]
#[specta::specta]
pub async fn focus_file_peek(
    state: State<'_, AppState>,
    source: FocusFileSource,
    max_lines: Option<u32>,
) -> CommandResult<String> {
    source.validate().map_err(invalid)?;
    let lines = max_lines.map_or(PEEK_DEFAULT_LINES, |n| n as usize);
    file_watch::peek(&state.remote, &source, lines)
        .await
        .map_err(|message| SerializableError::new(FOCUS_FILE_FAILED, message))
}
