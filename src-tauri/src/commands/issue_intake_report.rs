//! 设置 › 接入「最近研判」：最近一轮轮询的摘要（UI-C 第 8 步）。单独成文件，避免与
//! `issue_intake.rs` 的其他改动冲突；数据在 [`crate::issues::intake::runtime::last_report`]。

use crate::commands::error::CommandResult;
use crate::issues::intake::runtime;
use crate::issues::intake::tick_report::IntakeTickSummary;

/// 只读：本进程最近一轮轮询的计数与前几条错误（不含外部原文与凭据）。
/// 本进程还没跑过一轮时返回 `None`（启动后约 5 秒跑第一轮）。
#[tauri::command]
#[specta::specta]
pub async fn issue_intake_last_report() -> CommandResult<Option<IntakeTickSummary>> {
    Ok(runtime::last_report())
}
