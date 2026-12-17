//! `agent_output_*` IPC 薄入口。最终产物元数据以 `user.db.output` 为真源。
//!
//! IPC：
//!
//! - [`agent_output_list`]：按 `created_at` 正序列出 thread 的产出文件。
//! - [`agent_output_list_recent`]：cursor 分页只读查询（可按 thread 过滤，带总数与分组计数）。
//! - [`agent_output_open`]：用系统默认应用打开。
//! - [`agent_output_reveal`]：在系统文件管理器中定位并选中文件。
//! - [`agent_output_save_as`]：另存到用户选择的本地路径。
//! - [`agent_output_delete`]：删除单条产物（文件归属见 `FILE_OWNED_SOURCES`）。
//! - [`agent_output_cleanup`]：按 `output_retention_days` 清理过期日期目录。
//!
//! 旧 `{thread_id}/out/manifest.json` 在首次列表时由领域服务幂等导入且保留原文件。

use crate::agent_output::{
    AgentOutputCursor, AgentOutputDeleteResult, AgentOutputRecentPage, AgentOutputRecentQuery,
    AgentOutputService,
};
use crate::commands::error::{CommandResult, SerializableError};
use crate::security::path_norm::external_string;
use crate::state::{AccountScopeToken, AppState};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::State;

use super::agent_output_core;
use super::fs_local_ops::reveal_in_explorer;
use super::types::{agent_output_err, AgentOutputRow, CleanupResult};

/// 进程内只允许一个旧 manifest 导入任务，避免重复打开数千个文件与争抢 SQLite。
static LEGACY_IMPORT_RUNNING: AtomicBool = AtomicBool::new(false);

/// 解析 agent 产出的 stored_path（支持绝对路径、相对于 conversations_dir、
/// 相对于 thread 容器三种形式），供 `open` / `save_as` 复用。
fn resolve_output_path(
    conversations_dir: &Path,
    stored_path: &str,
    thread_id: Option<&str>,
) -> PathBuf {
    let p = PathBuf::from(stored_path);
    if p.is_absolute() && p.exists() {
        return p;
    }
    let try1 = conversations_dir.join(stored_path);
    if try1.exists() {
        return try1;
    }
    if let Some(tid) = thread_id {
        let try2 = conversations_dir.join(tid).join(stored_path);
        if try2.exists() {
            return try2;
        }
    }
    if p.is_absolute() {
        p
    } else {
        try1
    }
}

/// 列出指定 thread 的所有 agent 产出文件，按 `created_at` 正序。
///
#[tauri::command]
#[specta::specta]
pub async fn agent_output_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Vec<AgentOutputRow>> {
    const OP: &str = "agent_output_list";
    tracing::debug!(cmd = OP, thread_id_len = thread_id.len());
    let guard = state.fs_guard.read().await;
    AgentOutputService::new(state.user_root(), state.conversations_dir())
        .list_thread(&thread_id, &guard)
        .map_err(agent_output_command_error)
}

/// 最终产物按 `(created_at, id)` 倒序 cursor 分页；`thread_id` 只看该对话，
/// `group_boundaries` 语义与校验见 [`AgentOutputRecentQuery`]。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_list_recent(
    state: State<'_, AppState>,
    cursor: Option<AgentOutputCursor>,
    limit: Option<u32>,
    thread_id: Option<String>,
    group_boundaries: Option<Vec<i64>>,
) -> CommandResult<AgentOutputRecentPage> {
    const OP: &str = "agent_output_list_recent";
    tracing::debug!(cmd = OP, has_cursor = cursor.is_some(), limit);
    let service = AgentOutputService::new(state.user_root(), state.conversations_dir());
    let query = AgentOutputRecentQuery {
        cursor: cursor.as_ref(),
        limit,
        thread_id: thread_id.as_deref(),
        group_boundaries: group_boundaries.as_deref().unwrap_or_default(),
    };
    // SQLite 是唯一真源，必须先立即返回现有记录；旧 manifest 兼容迁移不得阻塞列表。
    let page = service
        .list_recent(query)
        .map_err(agent_output_command_error)?;
    schedule_legacy_import(&state).await;
    Ok(page)
}

async fn schedule_legacy_import(state: &AppState) {
    if LEGACY_IMPORT_RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let guard = state.fs_guard.read().await.clone();
    let service = AgentOutputService::new(state.user_root(), state.conversations_dir());
    crate::runtime::spawn_blocking(move || {
        let result = service.import_all_manifests_once(&guard);
        LEGACY_IMPORT_RUNNING.store(false, Ordering::Release);
        match result {
            Ok(()) => tracing::info!(
                target: "agent_output",
                "legacy output manifest import completed"
            ),
            Err(error) => tracing::warn!(
                target: "agent_output",
                code = error.code(),
                retryable = error.retryable(),
                "legacy output manifest import failed: {error}"
            ),
        }
    });
}

fn agent_output_command_error(error: crate::agent_output::AgentOutputError) -> SerializableError {
    agent_output_core::command_error(error)
}

/// 把历史相对路径或内部 Win32 路径解析为编辑工作区可直接使用的绝对外部路径。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_resolve(
    state: State<'_, AppState>,
    stored_path: String,
    thread_id: Option<String>,
) -> CommandResult<String> {
    const OP: &str = "agent_output_resolve";
    let output_path = resolve_output_path(
        &state.conversations_dir(),
        &stored_path,
        thread_id.as_deref(),
    );
    let path = if output_path.is_file() {
        output_path
    } else {
        // 新产物也可能直接写在 thread 绑定的工作区。相对路径必须按该 thread
        // 的 workspace 解析，不能按 Tauri 进程 CWD，也不能误当 conversations/out。
        let guard = state.fs_guard.read().await;
        guard
            .validate_path_for_thread(&stored_path, thread_id.as_deref())
            .map_err(|error| SerializableError::validation(format!("{OP}.path: {error}")))?
    };
    if !path.is_file() {
        return Err(SerializableError::validation(format!(
            "{OP}.path: 文件不存在: {}",
            path.display()
        )));
    }
    Ok(external_string(&path))
}

/// 用系统默认应用打开指定 agent 产出文件。支持相对路径（相对
/// `conversations_dir` 或 thread 容器）。
///
/// 失败语义：
/// - 文件不存在 → `VALIDATION_FAILED`（入参指向无效路径）。
/// - 可执行文件 → `FS_OPEN_EXECUTABLE_BLOCKED`。
/// - 系统调用失败 → `AGENT_OUTPUT_OP_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_open(
    state: State<'_, AppState>,
    stored_path: String,
    thread_id: Option<String>,
) -> CommandResult<()> {
    const OP: &str = "agent_output_open";

    let p = resolve_output_path(
        &state.conversations_dir(),
        &stored_path,
        thread_id.as_deref(),
    );
    if !p.exists() {
        return Err(SerializableError::validation(format!(
            "{OP}.path: 文件不存在: {}",
            p.display()
        )));
    }
    crate::security::exec_guard::ensure_system_openable(OP, &p)?;
    crate::security::open_path(&p).map_err(|e| agent_output_err(OP, "open", e))
}

/// 在系统文件管理器中定位并选中指定 agent 产出文件。支持相对路径（相对
/// `conversations_dir` 或 thread 容器）。
///
/// 失败语义：
/// - 文件不存在 → `VALIDATION_FAILED`（入参指向无效路径）。
/// - 系统调用失败 → `AGENT_OUTPUT_OP_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_reveal(
    state: State<'_, AppState>,
    stored_path: String,
    thread_id: Option<String>,
) -> CommandResult<()> {
    const OP: &str = "agent_output_reveal";

    let p = resolve_output_path(
        &state.conversations_dir(),
        &stored_path,
        thread_id.as_deref(),
    );
    if !p.exists() {
        return Err(SerializableError::validation(format!(
            "{OP}.path: 文件不存在: {}",
            p.display()
        )));
    }
    reveal_in_explorer(&p).map_err(|e| agent_output_err(OP, "reveal", e))
}

/// 把 agent 产出文件另存到用户选择的本地路径。
///
/// 失败语义：
/// - 源文件不存在 → `VALIDATION_FAILED`。
/// - 拷贝失败 → `AGENT_OUTPUT_OP_FAILED`。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_save_as(
    state: State<'_, AppState>,
    stored_path: String,
    dest_path: String,
    thread_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    const OP: &str = "agent_output_save_as";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;

    let src = resolve_output_path(
        &state.conversations_dir(),
        &stored_path,
        thread_id.as_deref(),
    );
    if !src.exists() {
        return Err(SerializableError::validation(format!(
            "{OP}.src: 源文件不存在: {}",
            src.display()
        )));
    }
    std::fs::copy(&src, &dest_path).map_err(|e| agent_output_err(OP, "copy", e))?;
    Ok(())
}

/// 删除一条产物：摘掉索引；智能体自己产出的文件一并删除，用户既有文件保留。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<AgentOutputDeleteResult> {
    const OP: &str = "agent_output_delete";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    let guard = state.fs_guard.read().await;
    AgentOutputService::new(state.user_root(), state.conversations_dir())
        .delete(&id, &guard)
        .map_err(agent_output_command_error)
}

/// 按 `user_config.output_retention_days` 清理历史 `out/<日期>` 目录：薄入口，清单与删除在
/// [`agent_output_core`]（终端 `storage.cleanup.run` 共用）。
///
/// 失败语义（与改造前不同）：某个日期目录删不掉时跳过它、计进 `failed_dirs`，其余照删，不再整次报错；
/// 删完同步产物索引失败才回 `Err`。
#[tauri::command]
#[specta::specta]
pub async fn agent_output_cleanup(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<CleanupResult> {
    const OP: &str = "agent_output_cleanup";
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(&state, Some(&scope_token), OP)?;
    agent_output_core::run(&state).await
}
