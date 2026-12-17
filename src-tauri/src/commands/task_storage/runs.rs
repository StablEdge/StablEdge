//! `task_run_*` 域命令：运行记录（任务级 + 节点级）读写 + `MAX_RUNS` 截尾。
//!
//! 3 条 IPC：
//!
//! - [`task_run_list`]：纯读运行索引（摘要行）。
//! - [`task_run_get`]：纯读 `{run_id}.json`（含节点级记录）。
//! - [`task_run_save`]：持锁校验任务存在 → 写记录文件 + 更新运行索引；
//!   超过 [`limits::MAX_RUNS`] 时按倒序裁剪并 best-effort 清理孤儿记录
//!   （失败仅 warn，索引是真相源）。
//!
//! 写路径内核 [`save_run_record`] 只经 [`super::core_runs::save_run`] 调用（命令、任务引擎、调度器
//! 共用）；任何 run 记录落盘后都广播 `TASK_RUN_CHANGED`（设计 §11 事件驱动刷新）。

#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
use crate::commands::error::SerializableError;
use crate::state::{AccountScopeToken, AppState};
use std::path::Path;

use super::codes::task_storage_err;
#[cfg(feature = "gui")]
use super::core::host_ctx;
#[cfg(feature = "gui")]
use super::core_runs;
use super::definitions::require_task_exists;
use super::io::{read_json_vec, read_json_vec_or_quarantine, write_json_pretty};
use super::layout::{fs_layout, limits, runs_dir, validate_segment};
use super::types::{TaskRunIndexEntry, TaskRunRecord, TASK_SCHEMA_VERSION};

pub(crate) fn read_runs_index(runs_root: &Path) -> Result<Vec<TaskRunIndexEntry>, String> {
    read_json_vec(&runs_root.join(fs_layout::RUNS_INDEX))
}

fn read_runs_index_under_lock(
    guard: &tokio::sync::MutexGuard<'_, ()>,
    runs_root: &Path,
) -> Result<Vec<TaskRunIndexEntry>, String> {
    read_json_vec_or_quarantine(guard, &runs_root.join(fs_layout::RUNS_INDEX))
}

/// 由完整记录推导索引摘要行；`duration_ms` 从 RFC3339 时间对推导，
/// 解析失败（历史脏数据）时置 `None` 不硬扛。
fn index_entry_of(record: &TaskRunRecord) -> TaskRunIndexEntry {
    let duration_ms = match (&record.finished_at, &record.started_at) {
        (Some(finished), started) => {
            let f = chrono::DateTime::parse_from_rfc3339(finished);
            let s = chrono::DateTime::parse_from_rfc3339(started);
            match (f, s) {
                (Ok(f), Ok(s)) => u64::try_from((f - s).num_milliseconds()).ok(),
                _ => None,
            }
        }
        _ => None,
    };
    TaskRunIndexEntry {
        run_id: record.run_id.clone(),
        task_id: record.task_id.clone(),
        trigger: record.trigger,
        status: record.status,
        started_at: record.started_at.clone(),
        finished_at: record.finished_at.clone(),
        duration_ms,
    }
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn task_run_list(task_id: String) -> CommandResult<Vec<TaskRunIndexEntry>> {
    core_runs::list_runs(host_ctx()?, &task_id, limits::MAX_RUNS)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn task_run_get(task_id: String, run_id: String) -> CommandResult<TaskRunRecord> {
    core_runs::read_run(host_ctx()?, &task_id, &run_id)?.ok_or_else(|| {
        task_storage_err(
            "task_run_get.not_found",
            format!("运行记录不存在: {}", run_id),
        )
    })
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn task_run_save(
    record: TaskRunRecord,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    core_runs::save_run(host_ctx()?, &record, &scope_token).await
}

/// 写路径内核：持锁校验任务存在 → 写记录文件 + 更新运行索引 + `MAX_RUNS` 裁剪。**不**广播，
/// 由 [`super::core_runs::save_run`] 统一补发。
pub(super) async fn save_run_record(
    state: &AppState,
    record: &TaskRunRecord,
    scope_token: &AccountScopeToken,
) -> Result<(), SerializableError> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(state, Some(scope_token), "task_run_save")?;
    validate_segment("run_id", &record.run_id)?;
    if record.schema_version != TASK_SCHEMA_VERSION {
        return Err(task_storage_err(
            "task_run_save.schema_version",
            format!(
                "不支持的 schemaVersion: {}（当前 {}）",
                record.schema_version, TASK_SCHEMA_VERSION
            ),
        ));
    }
    let tasks_root = state.tasks_dir();
    let runs_root = runs_dir(state, &record.task_id)?;

    let guard = state.task_index_lock.lock().await;
    require_task_exists(&guard, &tasks_root, &record.task_id)
        .map_err(|e| task_storage_err("task_run_save.require_task", e))?;

    std::fs::create_dir_all(&runs_root)
        .map_err(|e| task_storage_err("task_run_save.create_runs_dir", e))?;
    write_json_pretty(
        &runs_root.join(fs_layout::run_record_file_name(&record.run_id)),
        record,
    )
    .map_err(|e| task_storage_err("task_run_save.write_record", e))?;

    let mut index = read_runs_index_under_lock(&guard, &runs_root)
        .map_err(|e| task_storage_err("task_run_save.read_index", e))?;
    index.retain(|existing| existing.run_id != record.run_id);
    index.insert(0, index_entry_of(record));

    let pruned = if index.len() > limits::MAX_RUNS {
        index.split_off(limits::MAX_RUNS)
    } else {
        vec![]
    };

    write_json_pretty(&runs_root.join(fs_layout::RUNS_INDEX), &index)
        .map_err(|e| task_storage_err("task_run_save.write_index", e))?;

    for old in pruned {
        let old_path = runs_root.join(fs_layout::run_record_file_name(&old.run_id));
        if let Err(e) = std::fs::remove_file(old_path) {
            tracing::warn!("task_run_save.prune_record: {}", e);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::types::{TaskRunRecord, TaskRunStatus, TaskTrigger};

    #[test]
    fn old_run_json_without_trace_fields_still_loads() {
        let json = r#"{
            "schemaVersion": 1,
            "runId": "run-1",
            "taskId": "task-1",
            "trigger": "manual",
            "status": "succeeded",
            "startedAt": "2026-01-01T00:00:00Z",
            "finishedAt": "2026-01-01T00:00:01Z",
            "summary": "ok",
            "nodeRuns": [{
                "nodeId": "start",
                "type": "start",
                "status": "succeeded",
                "startedAt": "2026-01-01T00:00:00Z",
                "finishedAt": "2026-01-01T00:00:01Z"
            }]
        }"#;
        let record: TaskRunRecord = serde_json::from_str(json).expect("旧记录应能反序列化");
        assert!(record.logs.is_none());
        assert!(matches!(record.trigger, TaskTrigger::Manual));
        assert!(matches!(record.status, TaskRunStatus::Succeeded));
        assert_eq!(record.node_runs.len(), 1);
        assert!(record.node_runs[0].seq.is_none());
        assert!(record.node_runs[0].duration_ms.is_none());
        assert!(record.node_runs[0].outputs_preview.is_none());
    }
}
