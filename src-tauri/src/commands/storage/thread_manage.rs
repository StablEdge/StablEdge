//! 对话的改名 / 置顶（及其它基础信息）、删除、读信息、读全部段：图形版 `thread_update` /
//! `thread_delete`（[`super::conversations`]，gui 门控）、终端桥（`tui_bridge::threads_manage`）与
//! 纯终端宿主的手机随行业务层（`mobile::business::headless`）共用的唯一主体。
//!
//! 锁序同图形版：先账号作用域读锁，再 `conversations_index_lock`。图形版命令自己先核对前端的
//! 作用域令牌（`account_write_guard`）再调 `*_in_scope`；宿主自己调的 [`rename`] / [`set_pinned`] /
//! [`delete`] 不带令牌。宿主侧删除先停掉这条对话在跑的流并等它们退出登记（同图形版删除前先
//! `stopStreaming`；图形版前端自己先停）。宿主侧改名另让图形版侧栏刷新（图形版前端改名时它自己知道）。

use std::time::Duration;

use serde_json::{json, Value};

use crate::commands::agent::abort::agent_abort_stream_inner;
use crate::commands::error::CommandResult;
use crate::ipc::constants::events::CHANNEL_THREAD_CHANGED;
use crate::state::AppState;
use crate::tui_bridge::CHANNEL_RETITLED_FIELD;

use super::conversations_support::with_thread_db;
use super::thread_db::{self, ThreadUpdatePatch};
use super::types::{default_cache_epoch, thread_err, ThreadInfo};

/// 删除前等在跑的流退出登记：每次等多久、最多等几次（共 3 秒；退不干净也照删）。
const STREAM_EXIT_POLL: Duration = Duration::from_millis(50);
const STREAM_EXIT_POLLS: usize = 60;

/// 写基础信息的主体（调用方已持账号作用域读锁）；改了标题就通知终端（对话不存在时也通知，
/// 同原 `thread_update`）。返回对话在不在：不在时什么也不写。
pub(super) async fn update_in_scope(
    state: &AppState,
    id: String,
    patch: ThreadUpdatePatch,
) -> CommandResult<bool> {
    let _index_guard = state.conversations_index_lock.lock().await;
    let (retitled, changed) = (patch.title.is_some(), id.clone());
    let existed = with_thread_db(state, "thread_update.join", move |conn| {
        let existed = thread_db::get_thread(conn, &id)
            .map_err(|e| thread_err("thread_update.db", e))?
            .is_some();
        if existed {
            thread_db::update_thread_retrying(conn, &id, patch)
                .map_err(|e| thread_err("thread_update.db", e))?;
        }
        Ok(existed)
    })
    .await?;
    if retitled {
        crate::tui_bridge::thread_changed(Some(&changed), crate::tui_bridge::thread_change::TITLE);
    }
    Ok(existed)
}

/// 宿主自己写（不带令牌）。
async fn update(state: &AppState, id: &str, patch: ThreadUpdatePatch) -> CommandResult<bool> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    update_in_scope(state, id.to_owned(), patch).await
}

/// 改标题（同侧栏「重命名」，调用方已 trim / 截断）。通知各一次：终端 `threads_changed(title)`
/// （写库主体发），图形版侧栏刷新（[`announce_renamed`]）。对话不在时什么也不写、不刷侧栏
/// （调用方要报「不存在」就先查 [`thread_info`]）。
pub(crate) async fn rename(state: &AppState, id: &str, title: &str) -> CommandResult<()> {
    let patch = ThreadUpdatePatch {
        title: Some(title.to_owned()),
        ..ThreadUpdatePatch::default()
    };
    if update(state, id, patch).await? {
        let running = super::thread_running::running_threads(state, &[id.to_owned()]).await;
        announce_renamed(id, !running.is_empty());
    }
    Ok(())
}

/// 宿主侧改名后让图形版侧栏刷新（同渠道轮次的 `channel_thread_changed`，`busy` 是真实运行状态）。
/// 载荷带 [`CHANNEL_RETITLED_FIELD`]：终端桥的转发据此跳过，终端不会再收一遍。纯终端宿主没有窗口，
/// 事件只进宿主内总线、转发跳过，等于空操作；宿主上下文没注册时只记 debug。
pub(super) fn announce_renamed(id: &str, busy: bool) {
    let payload = json!({ "thread_id": id, "busy": busy, CHANNEL_RETITLED_FIELD: true });
    if let Err(error) = crate::host::emit(CHANNEL_THREAD_CHANGED, payload) {
        tracing::debug!(%error, "thread rename: sidebar refresh not sent");
    }
}

/// 置顶 / 取消置顶（同侧栏「置顶」）。
pub(crate) async fn set_pinned(state: &AppState, id: &str, pinned: bool) -> CommandResult<()> {
    let patch = ThreadUpdatePatch {
        is_pinned: Some(pinned),
        ..ThreadUpdatePatch::default()
    };
    update(state, id, patch).await.map(drop)
}

/// 建对话的主体（调用方已持账号作用域读锁、已核对令牌）：图形版 `thread_create` 与办公室
/// （`crate::team_core`）共用。同 id 已存在时原样返回已有条目；`hidden` 时在同一次写入里设成隐藏
/// （子代理过程线程、办公室），不进侧栏、不通知终端对话列表。`parent_thread_id`：子代理线程记下父对话，
/// 删父对话时连带删掉（`thread_db::mark_hidden_child`）；办公室传 `None`。
pub(crate) async fn create_in_scope(
    state: &AppState,
    id: String,
    title: String,
    workspace_uuid: Option<String>,
    hidden: bool,
    parent_thread_id: Option<String>,
) -> CommandResult<ThreadInfo> {
    let _index_guard = state.conversations_index_lock.lock().await;
    let thread_id = id.clone();
    let (thread, created) = with_thread_db(state, "thread_create.join", move |conn| {
        if let Some(found) = thread_db::get_thread(conn, &thread_id)
            .map_err(|e| thread_err("thread_create.get", e))?
        {
            return Ok((found, false));
        }
        let thread = new_thread_info(thread_id.clone(), title, workspace_uuid.clone());
        thread_db::upsert_thread(conn, &thread)
            .map_err(|e| thread_err("thread_create.upsert", e))?;
        thread_db::mark_hidden_child(conn, &thread_id, Some(hidden), parent_thread_id.as_deref())
            .map_err(|e| thread_err("thread_create.set_hidden", e))?;
        thread_db::save_messages(conn, &thread_id, "[]", 0)
            .map_err(|e| thread_err("thread_create.init_messages", e))?;
        if let Some(ref ws_uuid) = workspace_uuid {
            thread_db::bind_workspace(conn, ws_uuid, &thread_id)
                .map_err(|e| thread_err("thread_create.bind_workspace", e))?;
        }
        Ok((thread, true))
    })
    .await?;
    if !created {
        return Ok(thread);
    }
    if !hidden {
        crate::tui_bridge::thread_changed(Some(&id), crate::tui_bridge::thread_change::CREATED);
    }
    let resolver = state.fs_guard.read().await.thread_scope_resolver();
    resolver.invalidate(&id);
    let _ = resolver.resolve_async(&id).await;
    Ok(thread)
}

fn new_thread_info(id: String, title: String, workspace_uuid: Option<String>) -> ThreadInfo {
    let now = chrono::Utc::now().timestamp_millis();
    ThreadInfo {
        id,
        title,
        created_at: now,
        updated_at: now,
        is_pinned: false,
        msg_count: 0,
        token_count: 0,
        summary: None,
        workspace_uuid,
        cache_epoch: default_cache_epoch(),
        history_trim_fingerprint: String::new(),
        structure_fingerprint: String::new(),
        scope_fingerprint: String::new(),
        model_config_fingerprint: String::new(),
        cache_boundary_pending: None,
        usage_segment_id: None,
        mode_signature: None,
        forked_from: None,
        archived_at: None,
    }
}

/// 删除的主体（调用方已持账号作用域读锁、已停流）：DB 强语义，附件 / 产出 / 改动缓存清理
/// best-effort，见 `thread_delete_core`。`cascade_subagents` 只有用户主动删的入口传 true（Q-286-6）。
pub(crate) async fn delete_in_scope(
    state: &AppState,
    id: &str,
    cascade_subagents: bool,
) -> CommandResult<()> {
    let _index_guard = state.conversations_index_lock.lock().await;
    super::thread_delete_core::delete_thread_locked(state, id, cascade_subagents).await
}

/// 宿主侧删除（同侧栏「删除」）：先停在跑的流（最多等 3 秒），再删。
pub(crate) async fn delete(
    state: &AppState,
    id: &str,
    cascade_subagents: bool,
) -> CommandResult<()> {
    delete_counting(state, id, cascade_subagents)
        .await
        .map(drop)
}

/// 同 [`delete`]，另回停掉了几条在跑的流（终端桥报给确认后的应答）。
pub(crate) async fn delete_counting(
    state: &AppState,
    id: &str,
    cascade_subagents: bool,
) -> CommandResult<usize> {
    // 停流放在锁外：流收尾落库要拿索引锁。
    let aborted = stop_thread_streams(state, id).await;
    let _scope_guard = state.account_scope_write_lock.read().await;
    delete_in_scope(state, id, cascade_subagents).await?;
    Ok(aborted)
}

/// 停掉这条对话在跑的流，等它们退出登记（最多 [`STREAM_EXIT_POLLS`] × [`STREAM_EXIT_POLL`]）；
/// 返回停掉的条数。停不掉只记日志。
async fn stop_thread_streams(state: &AppState, id: &str) -> usize {
    let stream_ids = thread_stream_ids(state, id).await;
    for stream_id in &stream_ids {
        if let Err(error) = agent_abort_stream_inner(state, Some(stream_id.clone()), None).await {
            tracing::warn!(code = %error.code, "thread delete: stream abort failed");
        }
    }
    for _ in 0..STREAM_EXIT_POLLS {
        if stream_ids.is_empty() || thread_stream_ids(state, id).await.is_empty() {
            break;
        }
        tokio::time::sleep(STREAM_EXIT_POLL).await;
    }
    stream_ids.len()
}

async fn thread_stream_ids(state: &AppState, id: &str) -> Vec<String> {
    state
        .stream_abort
        .read()
        .await
        .active_streams()
        .into_iter()
        .filter(|stream| stream.thread_id == id)
        .map(|stream| stream.stream_id)
        .collect()
}

/// 一条对话的基础信息；不存在为 `None`。
pub(crate) async fn thread_info(state: &AppState, id: &str) -> CommandResult<Option<ThreadInfo>> {
    let _index_guard = state.conversations_index_lock.lock().await;
    let id = id.to_owned();
    with_thread_db(state, "thread_info.join", move |conn| {
        thread_db::get_thread(conn, &id).map_err(|e| thread_err("thread_info.db", e))
    })
    .await
}

/// 一条对话落库的全部段（前端 `ChatSegment` 形状，读序未排）。没有消息时为空表。
pub(crate) async fn load_segments(state: &AppState, id: &str) -> CommandResult<Vec<Value>> {
    let _index_guard = state.conversations_index_lock.lock().await;
    let id = id.to_owned();
    let raw = with_thread_db(state, "thread_export.join", move |conn| {
        thread_db::load_messages(conn, &id).map_err(|e| thread_err("thread_export.db", e))
    })
    .await?;
    serde_json::from_str(&raw).map_err(|e| thread_err("thread_export.parse", e))
}

#[cfg(test)]
#[path = "thread_manage_tests.rs"]
mod tests;
