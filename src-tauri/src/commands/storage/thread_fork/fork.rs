//! 分叉主体（两种宿主都编）：图形版 `thread_fork` 命令与纯终端宿主的手机分叉
//! （`mobile::business::headless`）共用。调用方先持账号作用域读锁（图形版还要核对作用域令牌）。

use crate::commands::error::{CommandResult, SerializableError};
use crate::git_worktree;
use crate::security::thread_scope::ThreadScope;
use crate::state::AppState;

use super::super::conversations_support::with_thread_db;
use super::super::thread_db;
use super::super::types::{default_cache_epoch, thread_err, ThreadForkOrigin, ThreadInfo};
use super::{
    copy_input_attachments, fork_segments, is_hidden, notify_forked, ForkError, ThreadForkRequest,
    CHANNEL_THREAD_PREFIX, TASK_BUILDER_MODE_SIGNATURE,
};

/// 从父对话的某个已完成回合分叉出一条新对话，返回新对话条目。
pub(crate) async fn fork_thread(
    state: &AppState,
    request: ThreadForkRequest,
) -> CommandResult<ThreadInfo> {
    let ThreadForkRequest {
        parent_thread_id: parent_id,
        new_thread_id: child_id,
        anchor_turn_id,
        title,
        worktree,
    } = request;
    if parent_id.starts_with(CHANNEL_THREAD_PREFIX) {
        return Err(SerializableError::validation("渠道对话不支持分叉"));
    }
    if child_id.is_empty() || child_id == parent_id {
        return Err(SerializableError::validation("分叉目标 id 无效"));
    }
    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    let user_root = state.user_root();
    // `git worktree add` 要检出整棵树，放在对话索引锁之外，不挡其它对话的读写。
    if worktree {
        let scope = resolver.resolve_async(&parent_id).await;
        let ThreadScope::Local { root } = &*scope else {
            return Err(SerializableError::validation(
                "只有绑定单个本地项目的对话能在独立工作树中分叉",
            ));
        };
        let parent_worktree = git_worktree::session(&parent_id);
        git_worktree::create_session(&user_root, &child_id, root, parent_worktree.as_deref())
            .await
            .map_err(|e| SerializableError::validation(e.to_string()))?;
    }
    let _index_guard = state.conversations_index_lock.lock().await;
    let conversations_dir = state.conversations_dir();
    let thread_id = child_id.clone();
    let written = with_thread_db(state, "thread_fork.join", move |conn| {
        let parent = thread_db::get_thread(conn, &parent_id)
            .map_err(|e| thread_err("thread_fork.get_parent", e))?
            .ok_or_else(|| SerializableError::validation("父对话不存在"))?;
        if is_hidden(conn, &parent_id).map_err(|e| thread_err("thread_fork.hidden", e))? {
            return Err(SerializableError::validation("子代理对话不支持分叉"));
        }
        if parent.mode_signature.as_deref() == Some(TASK_BUILDER_MODE_SIGNATURE) {
            return Err(SerializableError::validation("任务构建对话不支持分叉"));
        }
        if thread_db::get_thread(conn, &thread_id)
            .map_err(|e| thread_err("thread_fork.get_child", e))?
            .is_some()
        {
            return Err(SerializableError::validation("分叉目标 id 已存在"));
        }
        let raw = thread_db::load_messages(conn, &parent_id)
            .map_err(|e| thread_err("thread_fork.load_parent", e))?;
        let forked =
            fork_segments(&raw, &parent_id, &thread_id, &anchor_turn_id).map_err(|e| match e {
                ForkError::AnchorNotFound => SerializableError::validation(e.to_string()),
                ForkError::Parse(_) => thread_err("thread_fork.segments", e),
            })?;
        copy_input_attachments(&conversations_dir, &parent_id, &thread_id)
            .map_err(|e| thread_err("thread_fork.copy_attachments", e))?;
        let now = chrono::Utc::now().timestamp_millis();
        let thread = ThreadInfo {
            id: thread_id.clone(),
            title,
            created_at: now,
            updated_at: now,
            is_pinned: false,
            msg_count: forked.msg_count,
            token_count: 0,
            summary: None,
            workspace_uuid: parent.workspace_uuid.clone(),
            cache_epoch: default_cache_epoch(),
            history_trim_fingerprint: String::new(),
            structure_fingerprint: String::new(),
            scope_fingerprint: String::new(),
            model_config_fingerprint: String::new(),
            cache_boundary_pending: None,
            usage_segment_id: None,
            mode_signature: parent.mode_signature.clone(),
            forked_from: Some(ThreadForkOrigin {
                thread_id: parent_id.clone(),
                anchor_turn_id,
                forked_at: now,
                cache_epoch: parent.cache_epoch.max(default_cache_epoch()),
                subagent_thread_id: None,
            }),
            archived_at: None,
        };
        let written = (|| {
            thread_db::upsert_thread(conn, &thread)?;
            thread_db::save_messages(conn, &thread_id, &forked.data, forked.msg_count)?;
            crate::storage::db::context_cycle::copy(conn, &parent_id, &thread_id)?;
            if let Some(ws_uuid) = &thread.workspace_uuid {
                thread_db::bind_workspace(conn, ws_uuid, &thread_id)?;
            }
            Ok::<(), rusqlite::Error>(())
        })();
        if let Err(e) = written {
            let _ = thread_db::delete_thread(conn, &thread_id);
            let _ = std::fs::remove_dir_all(conversations_dir.join(&thread_id));
            return Err(thread_err("thread_fork.write", e));
        }
        Ok(thread)
    })
    .await;
    let thread = match written {
        Ok(thread) => thread,
        Err(error) => {
            if worktree {
                let _ = git_worktree::discard_session(&user_root, &child_id, "").await;
            }
            return Err(error);
        }
    };

    resolver.invalidate(&child_id);
    let _ = resolver.resolve_async(&child_id).await;
    notify_forked(&thread);
    Ok(thread)
}
