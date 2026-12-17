//! Agent 提问的适用条件与归属（方案「主从提问进待确定」§1.1）。
//!
//! 适用 = 在 UI 上关联成主对话 + 协作对话（`thread_link` 里是主对话或从对话），判定只有
//! [`is_linked`] 一处。只靠 peer send/reply 收发消息的普通对话不适用；子代理（`subagent-`
//! 开头、隐藏）也不适用。归属（`master_thread_id`）：主对话取自己；从对话取它的主对话。
//! 回答一律送回调用对话本身。判定只读 `thread` 与 `thread_link`。

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::constants::{
    SCOPE_REASON_LINKED, SCOPE_REASON_NONE, SOURCE_KIND_MASTER_AGENT, SOURCE_KIND_SLAVE_AGENT,
    SUBAGENT_THREAD_PREFIX,
};
use crate::storage::db::thread_link;

/// 宿主给 sidecar 下发的适用条件：`{"eligible": bool, "reason": "linked"|"none"}`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuestionScope {
    pub eligible: bool,
    /// [`SCOPE_REASON_LINKED`] / [`SCOPE_REASON_NONE`]。
    pub reason: String,
}

impl QuestionScope {
    fn of(reason: &str) -> Self {
        Self {
            eligible: reason != SCOPE_REASON_NONE,
            reason: reason.to_owned(),
        }
    }
}

/// 调用对话在问题表里的位置：记到哪一组、`source_kind` 写什么。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Placement {
    pub master_thread_id: String,
    pub source_kind: &'static str,
}

/// 唯一判定：`thread_id` 是否关联成主对话 + 协作对话（在 `thread_link` 里是主对话或从对话），
/// 且对话存在、未隐藏、不是子代理线程（id 不以 [`SUBAGENT_THREAD_PREFIX`] 开头）。
///
/// * 只靠 peer send/reply 收发消息的普通对话一律不算，不管收过多少来信；
/// * 子代理和协作（co）对话是两个概念：子代理有问题一律走 ask_main 问主 Agent，不入表、
///   不弹面板卡；只有主 Agent 自己用 ask_user 问用户时，才按主对话规则入表；
/// * 从对话也算关联：它的 Agent 可以用 `question_ask` 往主对话的表里记问题。面板显示与否
///   只看是不是主对话，由前端判断，与这里无关。
///
/// [`question_scope`]、[`placement`] 与问题路由都只调用这里。
pub(crate) fn is_linked(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    if thread_id.starts_with(SUBAGENT_THREAD_PREFIX) {
        return Ok(false);
    }
    let visible = thread_link::thread_presence(conn, thread_id)?.is_some_and(|p| !p.hidden);
    if !visible {
        return Ok(false);
    }
    Ok(thread_link::get(conn, thread_id)?.is_some()
        || !thread_link::slave_ids(conn, thread_id)?.is_empty())
}

/// 调用对话的归属；不在适用范围（[`is_linked`] 为假）时返回 `None`。
/// 从对话记到它的主对话下；主对话记到自己名下。旧问题的 `master_thread_id` 不迁移。
pub(crate) fn placement(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<Placement>> {
    if !is_linked(conn, thread_id)? {
        return Ok(None);
    }
    let placement = match thread_link::get(conn, thread_id)? {
        Some(link) => Placement {
            master_thread_id: link.master_thread_id,
            source_kind: SOURCE_KIND_SLAVE_AGENT,
        },
        None => Placement {
            master_thread_id: thread_id.to_owned(),
            source_kind: SOURCE_KIND_MASTER_AGENT,
        },
    };
    Ok(Some(placement))
}

/// 判定 `thread_id` 能不能用 Agent 提问工具（`question_ask` / `question_list` / `question_resolve`）。
///
/// * `linked`：[`is_linked`] 为真（关联的主对话或从对话，未隐藏，不是子代理）；
/// * `none`：其余一律 `eligible = false`，包括只收发过 peer 消息的普通对话。
///
/// 构造 sidecar 请求时据此决定是否注册问题工具、是否注入规则、ask_user 是否镜像入表；
/// `/secure/question/ask|list|resolve` 也经 [`placement`] 拒绝不适用的调用对话。读库失败原样返回，由调用方决定降级。
pub(crate) fn question_scope(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<QuestionScope> {
    let reason = if is_linked(conn, thread_id)? {
        SCOPE_REASON_LINKED
    } else {
        SCOPE_REASON_NONE
    };
    Ok(QuestionScope::of(reason))
}

/// 在阻塞线程池里打开 user.db 读适用条件；构造 sidecar 请求时用，失败记 warn 并返回 `None`
/// （按不下发处理，sidecar 视为不适用）。
pub(crate) async fn question_scope_for_request(
    user_root: std::path::PathBuf,
    thread_id: String,
) -> Option<QuestionScope> {
    let result = tokio::task::spawn_blocking(move || {
        crate::storage::db::open_user_db(&user_root)
            .and_then(|conn| question_scope(&conn, &thread_id))
            .map_err(|error| (error.to_string(), thread_id))
    })
    .await;
    match result {
        Ok(Ok(scope)) => Some(scope),
        Ok(Err((error, thread_id))) => {
            tracing::warn!(%error, %thread_id, "read question scope failed");
            None
        }
        Err(error) => {
            tracing::warn!(%error, "read question scope task failed");
            None
        }
    }
}
