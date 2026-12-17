//! 预览「本电脑模式」确认审计（8-3）。启动预览时被接受的每个本电脑模式 Worker 写一行
//! `plugin_worker_audit`：挂在确认专用保留 id 名下、层级为 `studio_preview_confirm`，记时间、
//! Worker、预览包版本，以及当时「控制电脑」插件 5 分钟内有没有调用（用两种 status 表达）。
//! 行里看不出是哪个工程。用户授权 Agent 控制电脑后，Agent 代点视同本人操作，宿主不拦，只记这里。
//! 确认行不随预览停止清理（`teardown.rs` 只删预览 id 名下的行），按条数裁剪。

use std::path::Path;

use rusqlite::params;

use crate::plugin::layout::STUDIO_PREVIEW_CONFIRM_PLUGIN_ID;
use crate::plugin::workspace::PreviewBinding;
use crate::plugin_worker::audit;
use crate::plugin_worker::policy::runs_on_this_computer;
use crate::plugin_worker::types::{WorkerAuditRecord, WorkerExecutionPolicy, WorkerLayer};
use crate::storage::db::user_schema::open_user_db;

/// 内置「控制电脑」插件的 id。
pub(super) const PC_CONTROL_PLUGIN_ID: &str = "com.stabledge.pc-control";
/// 「控制电脑最近有调用」的窗口（毫秒）：窗口内它名下有任一 Worker 调用审计行即算。
pub(super) const PC_CONTROL_ACTIVE_WINDOW_MS: i64 = 5 * 60 * 1000;
/// 确认行最多保留的条数。每次写入后裁剪，只动「确认专用 id 且确认层级」的行。
pub(super) const CONFIRM_ROWS_KEPT: u32 = 200;
pub(super) const CONFIRM_METHOD: &str = "studio.preview.local_mode_confirm";
/// 已允许本电脑模式。
pub(super) const CONFIRM_STATUS_ALLOWED: &str = "allowed";
/// 已允许，且当时「控制电脑」5 分钟内有调用。
pub(super) const CONFIRM_STATUS_ALLOWED_PC_CONTROL_ACTIVE: &str = "allowed_pc_control_active";

/// 先写确认行，写成后才把这些 Worker 记进登记；写不进去就不开本电脑模式（预览照常启动，
/// unrestricted 调用仍被拒、不降级）。只接受预览包 manifest 里存在且推导为本电脑模式的 id。
/// 返回实际打开的 Worker id。
pub(super) fn confirm_local_mode(
    binding: &PreviewBinding,
    epoch: &str,
    requested: &[String],
    now_ms: i64,
) -> Vec<String> {
    let accepted: Vec<String> = binding
        .manifest()
        .workers
        .iter()
        .filter(|worker| requested.contains(&worker.id) && runs_on_this_computer(worker))
        .map(|worker| worker.id.clone())
        .collect();
    if accepted.is_empty() {
        return Vec::new();
    }
    if let Err(error) = record_confirmations(binding, epoch, &accepted, now_ms) {
        tracing::warn!(error = %error, "plugin_studio.preview_confirm_audit_failed");
        return Vec::new();
    }
    binding.enable_local_mode(&accepted)
}

fn record_confirmations(
    binding: &PreviewBinding,
    epoch: &str,
    accepted: &[String],
    now_ms: i64,
) -> rusqlite::Result<()> {
    let user_root = binding.user_root();
    let status = if pc_control_active(user_root, now_ms)? {
        CONFIRM_STATUS_ALLOWED_PC_CONTROL_ACTIVE
    } else {
        CONFIRM_STATUS_ALLOWED
    };
    for worker_id in accepted {
        let row = WorkerAuditRecord {
            audit_id: uuid::Uuid::new_v4().to_string(),
            request_id: epoch.to_owned(),
            plugin_id: STUDIO_PREVIEW_CONFIRM_PLUGIN_ID.to_owned(),
            plugin_version: Some(binding.manifest().version.clone()),
            worker_id: Some(worker_id.clone()),
            worker_instance_id: None,
            service_id: None,
            layer: WorkerLayer::StudioPreviewConfirm,
            method: CONFIRM_METHOD.to_owned(),
            policy: WorkerExecutionPolicy::Unrestricted,
            status: status.to_owned(),
            error_code: None,
            duration_ms: 0,
            created_at: now_ms,
        };
        audit::record(user_root, &row)?;
    }
    trim_confirmations(user_root)
}

/// 「控制电脑」名下 `now_ms` 之前窗口内（含边界）有没有任何调用审计行，不看状态。
pub(super) fn pc_control_active(user_root: &Path, now_ms: i64) -> rusqlite::Result<bool> {
    let since = now_ms.saturating_sub(PC_CONTROL_ACTIVE_WINDOW_MS);
    let conn = open_user_db(user_root)?;
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM plugin_worker_audit WHERE plugin_id=?1 AND created_at>=?2
         )",
        params![PC_CONTROL_PLUGIN_ID, since],
        |row| row.get(0),
    )
}

fn trim_confirmations(user_root: &Path) -> rusqlite::Result<()> {
    let conn = open_user_db(user_root)?;
    conn.execute(
        "DELETE FROM plugin_worker_audit
         WHERE plugin_id=?1 AND layer=?2 AND audit_id NOT IN (
            SELECT audit_id FROM plugin_worker_audit
            WHERE plugin_id=?1 AND layer=?2
            ORDER BY created_at DESC, rowid DESC
            LIMIT ?3
         )",
        params![
            STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
            WorkerLayer::StudioPreviewConfirm.as_str(),
            CONFIRM_ROWS_KEPT,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "confirm_audit_tests.rs"]
mod tests;
