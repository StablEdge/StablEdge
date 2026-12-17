//! `task_*` 定义域命令：任务定义 CRUD + 任务索引 + 图校验接线。
//!
//! 4 条 IPC（图形版薄包装，主体在 [`super::core`]，纯终端宿主共用）：
//!
//! - [`task_list`]：纯读任务索引（`tasks/index.json`），每行附下一次定时触发（[`super::list_item`]）。
//! - [`task_get`]：读取 `definition.json`；旧版先备份原文，再执行显式迁移和 typed 解析。
//! - [`task_save`]：图校验（结构性全量 + 定时任务追加无人值守校验，
//!   §4.6）→ 持锁写 `definition.json` + 更新索引。
//! - [`task_delete`]：持锁索引摘除 + 目录递归删除（物理删除失败降级 warn）。
//!
//! 写路径整段持 `AppState::task_index_lock`，读路径不取锁（依赖
//! atomic_write 契约）。本文件另留两种构建共用的索引读写基元。

#[cfg(feature = "gui")]
use crate::commands::error::CommandResult;
#[cfg(feature = "gui")]
use crate::state::AccountScopeToken;
use std::path::Path;

#[cfg(feature = "gui")]
use super::core::{self, host_ctx};
use super::index_tolerant::{read_index_doc, write_index_doc, TaskIndexDoc};
use super::io::{read_json_vec, read_json_vec_or_quarantine};
use super::layout::fs_layout;
#[cfg(feature = "gui")]
use super::list_item::TaskListItem;
#[cfg(feature = "gui")]
use super::types::TaskDefinition;
use super::types::TaskIndexEntry;

/// 逐条容错读（坏条目跳过）；顶层不是数组时退回整份解析并上抛错误。
pub(crate) fn read_task_index(tasks_root: &Path) -> Result<Vec<TaskIndexEntry>, String> {
    let path = tasks_root.join(fs_layout::TASK_INDEX);
    match read_index_doc(&path)? {
        Some(doc) => Ok(doc.entries),
        None => read_json_vec(&path),
    }
}

/// 持锁读：坏条目原样保留待写回；只有顶层都坏了才走 quarantine。
pub(super) fn read_task_index_under_lock(
    guard: &tokio::sync::MutexGuard<'_, ()>,
    tasks_root: &Path,
) -> Result<TaskIndexDoc, String> {
    let path = tasks_root.join(fs_layout::TASK_INDEX);
    match read_index_doc(&path)? {
        Some(doc) => Ok(doc),
        None => Ok(TaskIndexDoc::from_entries(read_json_vec_or_quarantine(
            guard, &path,
        )?)),
    }
}

pub(super) fn write_task_index(tasks_root: &Path, index: &TaskIndexDoc) -> Result<(), String> {
    write_index_doc(&tasks_root.join(fs_layout::TASK_INDEX), index)
}

/// 校验 `task_id` 仍存在于任务索引（run 写路径在锁内先过这一关，杜绝
/// "任务已删除但 run_save 把目录复活"的僵尸态）。
pub(super) fn require_task_exists(
    guard: &tokio::sync::MutexGuard<'_, ()>,
    tasks_root: &Path,
    task_id: &str,
) -> Result<(), String> {
    let index = read_task_index_under_lock(guard, tasks_root)?;
    if index.entries.iter().any(|t| t.id == task_id) {
        Ok(())
    } else {
        Err(format!("任务不存在或已删除: {}", task_id))
    }
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn task_list() -> CommandResult<Vec<TaskListItem>> {
    core::list_items(host_ctx()?)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn task_get(task_id: String) -> CommandResult<TaskDefinition> {
    core::load_definition(host_ctx()?, &task_id).await
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn task_save(
    definition: TaskDefinition,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    core::save_definition(host_ctx()?, &definition, &scope_token)
        .await
        .map(|_| ())
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn task_delete(task_id: String, scope_token: AccountScopeToken) -> CommandResult<()> {
    core::delete_definition(host_ctx()?, &task_id, &scope_token).await
}
