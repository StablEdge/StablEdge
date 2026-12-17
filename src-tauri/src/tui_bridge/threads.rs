//! 对话、项目：列出、新建、读历史；一轮用哪个模型（列模型与选模型见 [`super::models`]）。
//!
//! 全部读写的是图形版同一份库：终端里建的对话出现在桌面端侧栏，反过来也一样。

use std::collections::HashSet;

use serde_json::{json, Value};

use super::mode::mode_name;
use super::models_shape::check_model_in;
use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::text::{keys, localized};
use crate::commands::agent::headless_workers as workers;
use crate::commands::agent::models::enabled_model_keys;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::commands::storage::tui_threads_page::{self as page, Cursor};
use crate::commands::storage::{plan_segments, tui_threads};
use crate::state::AppState;

/// `threads.list` 默认条数。
const DEFAULT_THREAD_LIMIT: usize = 20;
/// `threads.messages` 默认取最近多少段。
const DEFAULT_SEGMENT_LIMIT: usize = 200;
/// 历史里每段最多回传多少字符（工具输出常常很长，终端只看个开头）。
const MAX_SEGMENT_CHARS: usize = 4000;
/// 往前翻页的游标参数（不透明，见 `tui_threads_page`）。
const BEFORE_PARAM: &str = "before";
/// `workspaces.list` 是否连已归档的项目一起列。
const INCLUDE_ARCHIVED_PARAM: &str = "include_archived";
/// 对话 id 前缀与长度上限（与前端 `chatIds` 同形：`thread-` + uuid）。
const THREAD_ID_PREFIX: &str = "thread-";
const MAX_THREAD_ID_LEN: usize = 128;
/// 历史段里子代理卡片的两个字段（只增不改：旧终端不认就忽略）。
const SLIM_WORKER_GROUP: &str = "worker_group";
const SLIM_AGENT_NAME: &str = "agent_name";
/// `threads.messages` 应答：这条对话绑了办公室（支3，只增不改：旧终端不认就忽略，旧宿主不带按 `false`）。
const FIELD_OFFICE: &str = "office";

/// 对话 id 只许字母数字、`-`、`_`：它会拼进路径，不能带分隔符或 `..`。
pub(super) fn validate_thread_id(raw: &str) -> Result<&str, BridgeError> {
    let id = raw.trim();
    let safe = id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if id.is_empty() || id.len() > MAX_THREAD_ID_LEN || !safe {
        return Err(localized(codes::BAD_REQUEST, keys::BAD_THREAD_ID, &[]));
    }
    Ok(id)
}

pub(super) fn new_thread_id() -> String {
    format!("{THREAD_ID_PREFIX}{}", uuid::Uuid::new_v4().simple())
}

fn limit_param(params: &Value, default: usize) -> usize {
    params
        .get("limit")
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .filter(|n| *n > 0)
        .unwrap_or(default)
}

/// 通知图形版侧栏刷新这条对话（与渠道轮次同一个事件）。
pub(super) fn notify_thread(thread_id: &str, busy: bool) {
    let _ = crate::host::emit(
        crate::ipc::constants::events::CHANNEL_THREAD_CHANGED,
        json!({ "thread_id": thread_id, "busy": busy }),
    );
}

pub(super) async fn list(params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    let limit = limit_param(params, DEFAULT_THREAD_LIMIT);
    let busy: HashSet<String> = state
        .stream_abort
        .read()
        .await
        .active_streams()
        .into_iter()
        .map(|stream| stream.thread_id)
        .collect();
    let rows = tui_threads::list_recent(state).await?;
    let items: Vec<Value> = rows
        .into_iter()
        .take(limit)
        .map(|thread| {
            json!({
                "id": thread.id,
                "title": thread.title,
                "updated_at": thread.updated_at,
                "msg_count": thread.msg_count,
                "workspace_uuid": thread.workspace_uuid,
                "busy": busy.contains(&thread.id),
                "mode": mode_name(thread.mode_signature.as_deref()),
            })
        })
        .collect();
    Ok(Value::from(items))
}

pub(super) async fn create(params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    let workspace = match optional_str(params, "workspace") {
        Some(wanted) => Some(resolve_workspace(state, wanted)?),
        None => None,
    };
    let title = optional_str(params, "title").unwrap_or_default();
    let id = new_thread_id();
    ChannelThreads::from(state)
        .ensure_thread(&id, title, workspace.as_deref())
        .await?;
    notify_thread(&id, false);
    Ok(json!({ "id": id, "workspace_uuid": workspace }))
}

/// 按 uuid 或名字找项目。
fn resolve_workspace(state: &AppState, wanted: &str) -> Result<String, BridgeError> {
    let rows = crate::storage::workspace_ops::list_workspaces(&state.user_root())
        .map_err(|e| BridgeError::new(codes::NOT_FOUND, e))?;
    rows.into_iter()
        .find(|row| row.uuid == wanted || row.name == wanted)
        .map(|row| row.uuid)
        .ok_or_else(|| {
            localized(
                codes::NOT_FOUND,
                keys::NO_SUCH_WORKSPACE,
                &[("name", wanted)],
            )
        })
}

/// `workspaces.list`：每项是图形版的 WorkspaceInfo（`uuid/name/path/kind` 之外多了置顶、归档、可访问性等）；
/// 已归档的项目默认不列（同图形版侧栏），`include_archived: true` 时一并列出。
pub(super) async fn workspaces(params: &Value) -> BridgeResult {
    let state = crate::host::app_state();
    let include_archived = params
        .get(INCLUDE_ARCHIVED_PARAM)
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let rows = crate::storage::workspace_ops::list_workspaces(&state.user_root())
        .map_err(|e| BridgeError::new(codes::NOT_FOUND, e))?;
    let items: Vec<Value> = rows
        .iter()
        .filter(|row| include_archived || row.archived_at.is_none())
        .map(crate::commands::workspace_core::row_to_info)
        .map(|info| serde_json::to_value(info).unwrap_or(Value::Null))
        .collect();
    Ok(Value::from(items))
}

/// 前端段（`ChatSegment`）里终端要看的几项；正文截到 [`MAX_SEGMENT_CHARS`]。
pub(super) fn slim_segment(segment: &Value) -> Value {
    let field = |key: &str| segment.get(key).cloned().unwrap_or(Value::Null);
    let content = segment
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let clipped: String = content.chars().take(MAX_SEGMENT_CHARS).collect();
    let mut slim = json!({
        "role": field("role"),
        "seg_type": field("segType"),
        "turn_id": field("turnId"),
        "tool_name": field("toolName"),
        "content": clipped,
        "truncated": clipped.len() < content.len(),
    });
    // 方案段带上方案对象原样（`metadata.plan`），终端据此重建方案卡。
    if let Some(plan) = segment
        .get("metadata")
        .and_then(|meta| meta.get(plan_segments::META_PLAN))
        .filter(|plan| plan.is_object())
        .filter(|_| segment.get("segType").and_then(Value::as_str) == Some(plan_segments::SEG_PLAN))
    {
        slim["plan"] = plan.clone();
    }
    // 子代理 / 成员卡片段带上 `metadata.workerGroup` 与发起者名，终端据此列成员结论。
    if segment.get("segType").and_then(Value::as_str) == Some(workers::SEG_WORKER_GROUP) {
        let meta = segment.get("metadata");
        let pick = |key: &str| meta.and_then(|m| m.get(key)).cloned();
        if let Some(group) = pick(workers::META_WORKER_GROUP).filter(Value::is_object) {
            slim[SLIM_WORKER_GROUP] = group;
        }
        if let Some(name) = pick(workers::META_AGENT_NAME).filter(Value::is_string) {
            slim[SLIM_AGENT_NAME] = name;
        }
    }
    slim
}

pub(super) async fn messages(params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, "thread_id")?)?;
    let state = crate::host::app_state();
    let tail = match optional_str(params, BEFORE_PARAM) {
        None => {
            let limit = limit_param(params, DEFAULT_SEGMENT_LIMIT);
            tui_threads::load_tail(state, thread_id, limit).await?
        }
        Some(raw) => {
            let cursor = Cursor::parse(raw).ok_or_else(bad_cursor)?;
            let limit = page::before_limit(Some(limit_param(params, page::BEFORE_DEFAULT_LIMIT)));
            page::load_page(state, thread_id, cursor, limit)
                .await?
                .ok_or_else(bad_cursor)?
        }
    };
    let skip = tail.omitted;
    let items: Vec<Value> = tail.segments.iter().map(slim_segment).collect();
    let model = ChannelThreads::from(state)
        .thread_model_key(thread_id)
        .await
        .unwrap_or(None);
    let signature = tui_threads::mode_signature(state, thread_id)
        .await
        .unwrap_or(None);
    // 读不了团队库时按普通对话：终端照常打开，发送时宿主仍按绑定判定。
    let office = crate::team_core::offices::office_team_id(state, thread_id)
        .await
        .is_ok_and(|team| team.is_some());
    Ok(json!({
        "segments": items, "omitted": skip, "model": model,
        "mode": mode_name(signature.as_deref()),
        "next_before": tail.next_before, "has_more": skip > 0,
        FIELD_OFFICE: office,
    }))
}

/// 游标解析不了，或和这条对话的存储格式对不上。
fn bad_cursor() -> BridgeError {
    localized(
        codes::BAD_REQUEST,
        super::protocol::account::keys::BAD_CURSOR,
        &[("name", BEFORE_PARAM)],
    )
}

/// 校验模型在可用清单里（清单拿不到时不拦，由发流时的校验兜底）。
async fn checked_model(state: &AppState, key: &str) -> Result<String, BridgeError> {
    check_model_in(&enabled_model_keys(state).await, key)
}

/// 这一轮用哪个模型：请求里指定的 > 对话记住的 > 可用清单第一个。选定后记到对话上。
pub(super) async fn turn_model(
    state: &AppState,
    thread_id: &str,
    requested: Option<&str>,
) -> Result<String, BridgeError> {
    let threads = ChannelThreads::from(state);
    let remembered = threads.thread_model_key(thread_id).await.unwrap_or(None);
    let key = match (requested, remembered) {
        (Some(key), _) => checked_model(state, key).await?,
        (None, Some(key)) => return Ok(key),
        (None, None) => enabled_model_keys(state)
            .await
            .into_iter()
            .next()
            .ok_or_else(|| localized(codes::NO_MODEL, keys::NO_MODEL, &[]))?,
    };
    threads.set_thread_model_key(thread_id, &key).await?;
    Ok(key)
}

/// 没登录回 `NOT_READY`（`turn.send` 与专注自动轮次共用）。StablEdge Me 没有登录，总是放行（见
/// [`super::account_gate::session_ready`]）。
pub(super) async fn ensure_logged_in(state: &AppState) -> Result<(), BridgeError> {
    if super::account_gate::session_ready(state).await {
        Ok(())
    } else {
        Err(localized(codes::NOT_READY, keys::NOT_LOGGED_IN, &[]))
    }
}

#[cfg(test)]
#[path = "threads_tests.rs"]
mod tests;
