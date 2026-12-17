//! 子执行线转成正式对话：`thread_promote_subagent`。
//!
//! 子代理跑完（成功、失败或取消）后，把它的隐藏线程复制成一条可见对话，用户可以接着它的
//! 过程继续聊。新对话的内容取决于子代理当初带不带记忆：
//!
//! - 不带记忆：子代理线程的全部 segment（任务 + 执行过程；有实例记忆的 operator 含此前各次运行）。
//! - 带记忆（上下文 Fork）：主对话截至派发那一轮（含该轮）+ 这一次运行的任务与执行过程。
//!   派发那一轮以助手回合结尾，后面接子代理的任务（用户消息），用户 / 助手交替保持不变。
//!
//! segment 按新顺序重新编号，id 统一改写成 `seg-{new}-{seqNo}`，避免主对话与子线程的 id 相撞。
//! 来源记为派出它的主对话；不带记忆时没有分叉点，也就不借主对话的缓存亲和键。

use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};

use super::conversations::with_thread_db;
use super::thread_db;
use super::thread_fork::{
    copy_input_attachments, fork_segments, is_hidden, notify_forked, seq_no, ForkError,
    CHANNEL_THREAD_PREFIX, TASK_BUILDER_MODE_SIGNATURE,
};
use super::types::{default_cache_epoch, thread_err, ThreadForkOrigin, ThreadInfo};

const SUBAGENT_THREAD_PREFIX: &str = "subagent-";

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPromoteSubagentRequest {
    /// 子代理的隐藏线程（`subagent-…`）。
    pub subagent_thread_id: String,
    /// 派出它的主对话。
    pub parent_thread_id: String,
    pub new_thread_id: String,
    pub title: String,
    /// 这一次运行的 worker id；带记忆时只复制这次运行的回合。
    pub worker_id: String,
    /// 带记忆时为派发那一轮的 assistant `turnId`；不带记忆时省略。
    pub anchor_turn_id: Option<String>,
}

#[derive(Debug)]
pub(super) struct PromotedSegments {
    pub data: String,
    pub msg_count: i64,
}

fn parse(raw: &str) -> Result<Vec<Value>, ForkError> {
    serde_json::from_str(raw).map_err(|e| ForkError::Parse(e.to_string()))
}

fn belongs_to_run(segment: &Value, worker_id: &str) -> bool {
    let marker = format!("-{worker_id}-");
    segment
        .get("turnId")
        .and_then(Value::as_str)
        .is_some_and(|turn| turn.contains(&marker))
}

/// 拼出新对话的 segment：可选的主对话前缀 + 子代理线程（带记忆时只取这一次运行）。
pub(super) fn promote_segments(
    parent: Option<(&str, &str, &str)>,
    subagent_raw: &str,
    new_id: &str,
    worker_id: &str,
) -> Result<PromotedSegments, ForkError> {
    let mut merged = match parent {
        Some((raw, parent_id, anchor)) => {
            parse(&fork_segments(raw, parent_id, new_id, anchor)?.data)?
        }
        None => Vec::new(),
    };
    let mut child = parse(subagent_raw)?;
    child.sort_by_key(seq_no);
    if parent.is_some() {
        child.retain(|segment| belongs_to_run(segment, worker_id));
    }
    if child.is_empty() {
        return Err(ForkError::Parse(
            "subagent thread has no segments for this run".into(),
        ));
    }
    merged.extend(child);

    for (seq, segment) in merged.iter_mut().enumerate() {
        let Some(obj) = segment.as_object_mut() else {
            continue;
        };
        obj.insert("threadId".into(), Value::String(new_id.to_owned()));
        obj.insert("seqNo".into(), Value::from(seq as i64));
        obj.insert("id".into(), Value::String(format!("seg-{new_id}-{seq}")));
    }
    let data = serde_json::to_string(&merged).map_err(|e| ForkError::Parse(e.to_string()))?;
    Ok(PromotedSegments {
        data,
        msg_count: merged.len() as i64,
    })
}

/// 把一个已结束的子代理执行线复制成正式对话，返回新对话条目。
#[tauri::command]
#[specta::specta]
pub async fn thread_promote_subagent(
    _app: AppHandle,
    state: State<'_, AppState>,
    request: ThreadPromoteSubagentRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadInfo> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    crate::commands::scope_guard::require_current_scope(
        &state,
        Some(&scope_token),
        "thread_promote_subagent",
    )?;
    let ThreadPromoteSubagentRequest {
        subagent_thread_id: subagent_id,
        parent_thread_id: parent_id,
        new_thread_id: new_id,
        title,
        worker_id,
        anchor_turn_id,
    } = request;
    if !subagent_id.starts_with(SUBAGENT_THREAD_PREFIX) {
        return Err(SerializableError::validation("不是子代理执行线"));
    }
    if parent_id.starts_with(CHANNEL_THREAD_PREFIX) && anchor_turn_id.is_some() {
        return Err(SerializableError::validation("渠道对话不支持分叉"));
    }
    if new_id.is_empty() || new_id == parent_id || new_id == subagent_id || worker_id.is_empty() {
        return Err(SerializableError::validation("转换目标 id 无效"));
    }
    let _index_guard = state.conversations_index_lock.lock().await;
    let conversations_dir = state.conversations_dir();
    let thread_id = new_id.clone();
    let thread = with_thread_db(&state, "thread_promote.join", move |conn| {
        let parent = thread_db::get_thread(conn, &parent_id)
            .map_err(|e| thread_err("thread_promote.get_parent", e))?
            .ok_or_else(|| SerializableError::validation("主对话不存在"))?;
        if is_hidden(conn, &parent_id).map_err(|e| thread_err("thread_promote.hidden", e))? {
            return Err(SerializableError::validation("主对话本身是子代理对话"));
        }
        if parent.mode_signature.as_deref() == Some(TASK_BUILDER_MODE_SIGNATURE) {
            return Err(SerializableError::validation("任务构建对话不支持转换"));
        }
        let subagent_hidden = match is_hidden(conn, &subagent_id) {
            Ok(hidden) => hidden,
            Err(rusqlite::Error::QueryReturnedNoRows) => false,
            Err(e) => return Err(thread_err("thread_promote.hidden", e)),
        };
        if !subagent_hidden {
            return Err(SerializableError::validation("子代理执行线不存在"));
        }
        if thread_db::get_thread(conn, &thread_id)
            .map_err(|e| thread_err("thread_promote.get_new", e))?
            .is_some()
        {
            return Err(SerializableError::validation("转换目标 id 已存在"));
        }
        let subagent_raw = thread_db::load_messages(conn, &subagent_id)
            .map_err(|e| thread_err("thread_promote.load_subagent", e))?;
        let parent_raw = match &anchor_turn_id {
            Some(_) => Some(
                thread_db::load_messages(conn, &parent_id)
                    .map_err(|e| thread_err("thread_promote.load_parent", e))?,
            ),
            None => None,
        };
        let prefix = parent_raw
            .as_deref()
            .zip(anchor_turn_id.as_deref())
            .map(|(raw, anchor)| (raw, parent_id.as_str(), anchor));
        let promoted = promote_segments(prefix, &subagent_raw, &thread_id, &worker_id).map_err(
            |e| match e {
                ForkError::AnchorNotFound => SerializableError::validation(e.to_string()),
                ForkError::Parse(_) => thread_err("thread_promote.segments", e),
            },
        )?;
        if anchor_turn_id.is_some() {
            copy_input_attachments(&conversations_dir, &parent_id, &thread_id)
                .map_err(|e| thread_err("thread_promote.copy_attachments", e))?;
        }

        let now = chrono::Utc::now().timestamp_millis();
        let thread = ThreadInfo {
            id: thread_id.clone(),
            title,
            created_at: now,
            updated_at: now,
            is_pinned: false,
            msg_count: promoted.msg_count,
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
                anchor_turn_id: anchor_turn_id.unwrap_or_default(),
                forked_at: now,
                cache_epoch: parent.cache_epoch.max(default_cache_epoch()),
                subagent_thread_id: Some(subagent_id.clone()),
            }),
            archived_at: None,
        };
        let written = (|| {
            thread_db::upsert_thread(conn, &thread)?;
            thread_db::save_messages(conn, &thread_id, &promoted.data, promoted.msg_count)?;
            if let Some(ws_uuid) = &thread.workspace_uuid {
                thread_db::bind_workspace(conn, ws_uuid, &thread_id)?;
            }
            Ok::<(), rusqlite::Error>(())
        })();
        if let Err(e) = written {
            let _ = thread_db::delete_thread(conn, &thread_id);
            let _ = std::fs::remove_dir_all(conversations_dir.join(&thread_id));
            return Err(thread_err("thread_promote.write", e));
        }
        Ok(thread)
    })
    .await?;

    let resolver = {
        let guard = state.fs_guard.read().await;
        guard.thread_scope_resolver()
    };
    resolver.invalidate(&new_id);
    let _ = resolver.resolve_async(&new_id).await;
    notify_forked(&thread);
    Ok(thread)
}

#[cfg(test)]
#[path = "thread_promote_tests.rs"]
mod tests;
