//! 删除一条对话的共用流程：`thread_delete` 与 `thread_purge`（归档区彻底删除）都走这里。
//!
//! 调用方必须已持有 `account_scope_write_lock` 读锁与 `conversations_index_lock`，
//! 这样 `thread_purge` 的前置校验和删除落在同一把锁里，中间不会插进别的写。

#[cfg(feature = "gui")]
use tauri::State;

use crate::commands::error::CommandResult;
use crate::state::AppState;

use super::conversations_support::with_thread_db;
use super::thread_db;
use super::types::thread_err;

/// 删除确认框用（Q-286-6）：删这条对话会连带删除几个子代理对话（含子线程的子线程）。只读。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn thread_subagent_child_count(
    state: State<'_, AppState>,
    id: String,
) -> CommandResult<u32> {
    with_thread_db(&state, "thread_subagent_child_count.join", move |conn| {
        crate::storage::db::subagent_lineage::descendants(conn, &id)
            .map(|children| u32::try_from(children.len()).unwrap_or(u32::MAX))
            .map_err(|e| thread_err("thread_subagent_child_count.db", e))
    })
    .await
}

/// 删库（强语义，失败即返回错误）后做收尾；收尾各步都是 best-effort，失败只记日志。
/// `cascade_subagents`：只有用户主动删的入口传 true，见 `thread_db::delete_thread_rows`。
pub(super) async fn delete_thread_locked(
    state: &AppState,
    id: &str,
    cascade_subagents: bool,
) -> CommandResult<()> {
    let thread_id = id.to_owned();
    let children = with_thread_db(state, "thread_delete.join", move |conn| {
        thread_db::delete_thread_rows(conn, &thread_id, cascade_subagents)
            .map_err(|e| thread_err("thread_delete.db", e))
    })
    .await?;
    crate::tui_bridge::thread_changed(Some(id), crate::tui_bridge::thread_change::DELETED);
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    resolver.invalidate(id);
    let owned = id.to_owned();
    crate::commands::cicd_conversations::forget_threads(state, std::slice::from_ref(&owned));
    super::thread_worktree::settle_on_delete(state, id).await;
    crate::git_worktree::sandbox::spawn_purge(state.user_root());
    let edits_root = state.user_root();
    let edits_thread = owned.clone();
    let purged = tokio::task::spawn_blocking(move || {
        crate::edit_cache::purge_thread(&edits_root, &edits_thread)
    })
    .await;
    if let Ok(Err(e)) | Err(e) = purged.map_err(std::io::Error::other) {
        tracing::warn!(
            "thread_delete: 改动缓存清理失败（残留不影响对话删除）: id={} err={}",
            id,
            e
        );
    }

    let thread_dir = state.conversations_dir().join(id);
    if thread_dir.exists() {
        if let Err(e) = std::fs::remove_dir_all(&thread_dir) {
            tracing::warn!(
                "thread_delete: 物理目录删除失败（manifest 已去除条目，残留待 GC）: id={} dir={:?} err={}",
                id,
                thread_dir,
                e
            );
        }
    }

    // 旧式 flat file 清理本来就是幂等 best-effort
    let msg_file = state.conversations_dir().join(format!("{}.json", id));
    let _ = std::fs::remove_file(&msg_file);
    let out_file = state
        .conversations_dir()
        .join(format!("{}_outputs.json", id));
    let _ = std::fs::remove_file(&out_file);
    purge_child_files(state, children).await;
    Ok(())
}

/// 连带删掉的子代理隐藏线程：库行已随父对话删掉，这里清它们的改动缓存和对话目录（best-effort）。
async fn purge_child_files(state: &AppState, children: Vec<String>) {
    if children.is_empty() {
        return;
    }
    let root = state.user_root();
    let conversations = state.conversations_dir();
    let _ = tokio::task::spawn_blocking(move || {
        for child in &children {
            if let Err(e) = crate::edit_cache::purge_thread(&root, child) {
                tracing::warn!(
                    "thread_delete: 子线程改动缓存清理失败: id={} err={}",
                    child,
                    e
                );
            }
            let dir = conversations.join(child);
            if dir.exists() {
                if let Err(e) = std::fs::remove_dir_all(&dir) {
                    tracing::warn!("thread_delete: 子线程目录删除失败: id={} err={}", child, e);
                }
            }
        }
    })
    .await;
}
