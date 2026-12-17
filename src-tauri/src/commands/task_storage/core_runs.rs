//! 任务存储 core（两种构建都编）：运行记录的读写与 `TASK_RUN_CHANGED` 广播。
//!
//! 写路径内核仍是 [`super::runs::save_run_record`]（持锁校验任务存在 + `MAX_RUNS` 裁剪）；这里在它
//! 之上补「落盘后广播」，并经 [`HostContext::emit`] 发事件，取代 gui 专属的 `AppHandle::emit`。

use crate::commands::error::SerializableError;
use crate::host::context::HostContext;
use crate::ipc::constants::events::TASK_RUN_CHANGED;
use crate::ipc::payloads::TaskRunChangedPayload;
use crate::state::AccountScopeToken;

use super::codes::task_storage_err;
use super::core::ready_state;
use super::io::read_json_file;
use super::layout::{fs_layout, runs_dir, validate_segment};
use super::runs::{read_runs_index, save_run_record};
use super::types::{TaskRunIndexEntry, TaskRunRecord};

/// 运行索引（摘要行，新的在前），最多 `limit` 条。
pub(crate) fn list_runs(
    ctx: &HostContext,
    task_id: &str,
    limit: usize,
) -> Result<Vec<TaskRunIndexEntry>, SerializableError> {
    let runs_root = runs_dir(ready_state(ctx)?, task_id)?;
    let mut entries =
        read_runs_index(&runs_root).map_err(|e| task_storage_err("task_run_list.read_index", e))?;
    entries.truncate(limit);
    Ok(entries)
}

/// 读一条完整运行记录；文件不存在回 `None`，由调用方决定报什么码。
pub(crate) fn read_run(
    ctx: &HostContext,
    task_id: &str,
    run_id: &str,
) -> Result<Option<TaskRunRecord>, SerializableError> {
    validate_segment("run_id", run_id)?;
    let path = runs_dir(ready_state(ctx)?, task_id)?.join(fs_layout::run_record_file_name(run_id));
    read_json_file::<TaskRunRecord>(&path)
        .map_err(|e| task_storage_err("task_run_get.read_record", e))
}

/// 落一条运行记录并广播 `TASK_RUN_CHANGED`（广播失败只 warn，落盘为准）；终端桥同时推 `task.run_changed`。
pub(crate) async fn save_run(
    ctx: &HostContext,
    record: &TaskRunRecord,
    scope_token: &AccountScopeToken,
) -> Result<(), SerializableError> {
    save_run_record(ready_state(ctx)?, record, scope_token).await?;
    emit_run_changed(ctx, &payload_of(record));
    crate::tui_bridge::notify_task_run_changed(record);
    Ok(())
}

/// 记录 → 事件载荷（`status` 与 `TaskRunStatus` 的 serde 值一致）。
pub(crate) fn payload_of(record: &TaskRunRecord) -> TaskRunChangedPayload {
    let status = serde_json::to_value(record.status)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default();
    TaskRunChangedPayload {
        task_id: record.task_id.clone(),
        run_id: record.run_id.clone(),
        status,
    }
}

/// 广播 `TASK_RUN_CHANGED`（发给所有窗口与宿主内订阅方）。
pub(crate) fn emit_run_changed(ctx: &HostContext, payload: &TaskRunChangedPayload) {
    if let Err(e) = ctx.emit(TASK_RUN_CHANGED, payload.clone()) {
        tracing::warn!("emit task_run_changed failed: {}", e);
    }
}
