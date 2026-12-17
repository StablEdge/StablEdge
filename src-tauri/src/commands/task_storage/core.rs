//! 任务存储 core（两种构建都编）：任务定义、脚本源的读写。
//!
//! 图形版 `task_*` 命令和纯终端宿主（任务引擎、调度、终端桥）走同一份实现；`AppState` 一律经
//! [`ready_state`]（`HostContext::try_state`）取，未就绪回错不 panic，不碰 tauri `AppHandle`。运行记录的读写在 [`super::core_runs`]。
//!
//! 逻辑原样搬自 `definitions.rs` / `scripts.rs` 的命令主体，错误码、`op.step` 前缀不变。

use crate::commands::error::SerializableError;
use crate::host::context::HostContext;
use crate::state::{AccountScopeToken, AppState};

use super::codes::{state_not_ready, task_graph_invalid, task_storage_err};
use super::definitions::{read_task_index, read_task_index_under_lock, write_task_index};
use super::io::write_json_pretty;
use super::layout::{fs_layout, scripts_dir, task_dir, validate_segment};
use super::list_item::TaskListItem;
use super::types::{ScriptRuntime, TaskDefinition, TaskIndexEntry, TASK_SCHEMA_VERSION};
use super::validate::{validate_graph_structure, validate_unattended};

/// 取 `AppState`：宿主上下文已注册但 `AppState` 还没 manage（启动失败页、存储升级中）时回错。
/// sync 命令在主线程跑，这里不能用会 panic 的 `HostContext::state`。
pub(crate) fn ready_state(ctx: &HostContext) -> Result<&AppState, SerializableError> {
    ctx.try_state().ok_or_else(state_not_ready)
}

/// 任务列表（每行附下一次定时触发）：纯读 `tasks/index.json`。
pub(crate) fn list_items(ctx: &HostContext) -> Result<Vec<TaskListItem>, SerializableError> {
    read_task_index(&ready_state(ctx)?.tasks_dir())
        .map(|entries| super::list_item::list_items(entries, chrono::Utc::now()))
        .map_err(|e| task_storage_err("task_list.read_index", e))
}

/// 读任务定义；旧版先备份原文，再显式迁移并写回，最后 typed 解析（和 `task_get` 同一段代码）。
pub(crate) async fn load_definition(
    ctx: &HostContext,
    task_id: &str,
) -> Result<TaskDefinition, SerializableError> {
    let state = ready_state(ctx)?;
    let path = task_dir(state, task_id)?.join(fs_layout::TASK_DEFINITION);
    let _guard = state.task_index_lock.lock().await;
    let bytes = std::fs::read(&path)
        .map_err(|error| task_storage_err("task_get.read_definition", error))?;
    let raw = serde_json::from_slice(&bytes)
        .map_err(|error| task_storage_err("task_get.parse_definition", error))?;
    let migration = crate::node::migrate::migrate_task_definition(raw)
        .map_err(|error| task_storage_err("task_get.migrate_definition", error))?;
    if migration.changed {
        let backup = path.with_file_name(crate::node::migrate::TASK_DEFINITION_BACKUP);
        if !backup.exists() {
            crate::storage::json_store::atomic_write(&backup, &bytes)
                .map_err(|error| task_storage_err("task_get.backup_definition", error))?;
        }
        write_json_pretty(&path, &migration.value)
            .map_err(|error| task_storage_err("task_get.write_migrated_definition", error))?;
        tracing::info!(
            task_id = %task_id,
            from_version = migration.from_version,
            to_version = migration.to_version,
            backup = %backup.display(),
            "task definition migrated"
        );
    }
    serde_json::from_value(migration.value)
        .map_err(|error| task_storage_err("task_get.decode_definition", error))
}

/// 存任务定义：schema 版本 + 图结构校验（定时任务追加无人值守校验）→ 持锁写定义与索引。
/// 返回落盘的那一份。
pub(crate) async fn save_definition(
    ctx: &HostContext,
    definition: &TaskDefinition,
    scope_token: &AccountScopeToken,
) -> Result<TaskDefinition, SerializableError> {
    let state = ready_state(ctx)?;
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(state, Some(scope_token), "task_save")?;
    let dir = task_dir(state, &definition.id)?;
    let tasks_root = state.tasks_dir();

    // 写侧恒写当前 schema 版本（§5.5）：非当前版本直接拒绝，避免把未来 / 未知格式落盘。
    if definition.schema_version != TASK_SCHEMA_VERSION {
        return Err(task_storage_err(
            "task_save.schema_version",
            format!(
                "不支持的 schemaVersion: {}（当前 {}）",
                definition.schema_version, TASK_SCHEMA_VERSION
            ),
        ));
    }

    // 图校验在锁外做（纯计算）：结构性校验全量过；定时任务追加无人值守红线（§4.6）。
    validate_graph_structure(&definition.graph).map_err(task_graph_invalid)?;
    if definition.enabled && definition.schedule.is_some() {
        validate_unattended(&definition.graph).map_err(task_graph_invalid)?;
    }

    // 锁覆盖整段"实体写 + 索引写"事务。
    let guard = state.task_index_lock.lock().await;
    std::fs::create_dir_all(&dir).map_err(|e| task_storage_err("task_save.create_task_dir", e))?;
    write_json_pretty(&dir.join(fs_layout::TASK_DEFINITION), definition)
        .map_err(|e| task_storage_err("task_save.write_definition", e))?;

    let mut index = read_task_index_under_lock(&guard, &tasks_root)
        .map_err(|e| task_storage_err("task_save.read_index", e))?;
    index.remove_id(&definition.id);
    index.entries.insert(
        0,
        TaskIndexEntry {
            id: definition.id.clone(),
            name: definition.name.clone(),
            enabled: definition.enabled,
            schedule: definition.schedule.clone(),
            updated_at: definition.updated_at.clone(),
        },
    );
    write_task_index(&tasks_root, &index)
        .map_err(|e| task_storage_err("task_save.write_index", e))?;
    Ok(definition.clone())
}

/// 删任务：持锁摘索引 → 递归删目录（物理删除失败降级 warn，索引已摘）。
pub(crate) async fn delete_definition(
    ctx: &HostContext,
    task_id: &str,
    scope_token: &AccountScopeToken,
) -> Result<(), SerializableError> {
    let state = ready_state(ctx)?;
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(state, Some(scope_token), "task_delete")?;
    let dir = task_dir(state, task_id)?;
    let tasks_root = state.tasks_dir();

    let guard = state.task_index_lock.lock().await;
    let mut index = read_task_index_under_lock(&guard, &tasks_root)
        .map_err(|e| task_storage_err("task_delete.read_index", e))?;
    index.remove_id(task_id);
    write_task_index(&tasks_root, &index)
        .map_err(|e| task_storage_err("task_delete.write_index", e))?;

    if dir.exists() {
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            tracing::warn!(
                "task_delete.remove_dir: 删除任务目录失败（索引已删除）: {}",
                e
            );
        }
    }
    Ok(())
}

/// 读脚本源（不存在 → 空串，编辑器新建场景）。
pub(crate) fn read_script(
    ctx: &HostContext,
    task_id: &str,
    file_name: &str,
) -> Result<String, SerializableError> {
    validate_segment("file_name", file_name)?;
    let path = scripts_dir(ready_state(ctx)?, task_id)?.join(file_name);
    if !path.exists() {
        return Ok(String::new());
    }
    std::fs::read_to_string(&path).map_err(|e| task_storage_err("task_script_get.read", e))
}

/// 写（覆盖）脚本源，返回规范文件名（由 `node_id` + `runtime` 单点生成，调用方不自拼）。
pub(crate) async fn save_script(
    ctx: &HostContext,
    task_id: &str,
    node_id: &str,
    runtime: ScriptRuntime,
    content: &str,
    scope_token: &AccountScopeToken,
) -> Result<String, SerializableError> {
    let state = ready_state(ctx)?;
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        Some(scope_token),
        "task_script_save",
    )?;
    validate_segment("node_id", node_id)?;
    let dir = scripts_dir(state, task_id)?;
    let file_name = fs_layout::script_file_name(node_id, runtime);

    let _guard = state.task_index_lock.lock().await;
    std::fs::create_dir_all(&dir)
        .map_err(|e| task_storage_err("task_script_save.create_dir", e))?;
    crate::storage::json_store::atomic_write(&dir.join(&file_name), content.as_bytes())
        .map_err(|e| task_storage_err("task_script_save.write", e))?;
    Ok(file_name)
}

/// 图形版命令取宿主上下文（命令只在上下文注册之后才可能被调用）。
pub(crate) fn host_ctx() -> Result<&'static HostContext, SerializableError> {
    crate::host::context().map_err(|e| task_storage_err("host.context", e))
}
