//! 报告卡片「存入项目」的命令侧薄入口（方案 C 支10a）：图形版 `subagent_report_save_to_project`
//! 与终端桥 `subagent.report.save` 共用。逻辑（源报告校验、文件名、经文件网关写入、改动缓存）在
//! [`crate::security::subagent_report_save`]，与 Agent 的 `subagent_tool action=save_report`
//! （`POST /secure/subagent-report/save`）是同一份；这里只把结果和错误转成命令口径。
//!
//! 账号写锁由调用方拿（图形版 `account_write_guard`，桥 `manage::write_guard`），这里不碰。
//! 设计见《子代理状态与组合方案》5e「报告存入项目」。

use serde::Serialize;

use crate::commands::error::{CommandResult, SerializableError};
use crate::security::path_norm::external_string;
use crate::security::subagent_report::ERROR_INVALID_ID;
use crate::security::subagent_report_save::{save_to_project, SaveError};
use crate::state::AppState;

/// 账号写锁与错误消息用的操作名（与图形版命令同名）。
pub const OP_SAVE: &str = "subagent_report_save_to_project";

#[derive(Debug, Serialize, specta::Type)]
pub struct SavedReport {
    /// 写入后的绝对路径（外部格式）。
    pub path: String,
}

/// ID 不合法沿用参数校验错误码，其余按存入错误码返回。
fn to_command_error(error: SaveError) -> SerializableError {
    if error.code == ERROR_INVALID_ID {
        SerializableError::validation(error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

/// 把本对话 `worker_id` 的报告存到项目根下 `docs/subagent-reports/<标题>.md`，返回写入路径。
/// 调用方已拿住账号写锁。
pub async fn save(
    state: &AppState,
    thread_id: &str,
    worker_id: &str,
    title: &str,
) -> CommandResult<SavedReport> {
    let saved = save_to_project(
        &state.fs_guard,
        &state.conversations_dir(),
        &state.user_root(),
        thread_id,
        worker_id,
        Some(title),
    )
    .await
    .map_err(to_command_error)?;
    Ok(SavedReport {
        path: external_string(&saved.path),
    })
}
