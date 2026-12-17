//! 改发（编辑一条用户消息后从它重发）的截断主体（两种宿主都编）：纯终端宿主的手机随行
//! `message.edit`（`mobile::business::headless::edit`）用。逐项照图形版 planActions.ts
//! `branchAndResendInThread` 与 turnHistory.ts `commitHistoryBoundary`：
//!
//! 1. 找被编辑那一轮的用户段（`findUserSegment`：`turnId` 相同、`segType` 为 `user`）；找不到就不截断、
//!    什么也不写（回 `false`，同图形版「user segment not found」时跳过）；
//! 2. 截断前的整条对话按 `seqNo`、`createdAt` 排好写进备份（同 `thread_messages_backup`，失败只记日志）；
//! 3. 待提交的缓存边界 `{reason: "branch_resend", baseCacheEpoch}` 写进 `cache_boundary_pending`，
//!    `baseCacheEpoch` 取 max(1, 库里的 `cache_epoch`)（同 `authoritativeCacheEpoch`），结构 / 截断指纹
//!    清空（同那次 `thread_update`）；
//! 4. 只留 `seqNo` 小于那条用户段的段，按正文版本条件整条保存（同 `saveThreadSegmentsStrict`）。
//!
//! 全程在账号读锁与对话写锁里（`with_thread_db_locked`，令牌由宿主按当前作用域签发）。停流
//! （`confirmThreadCancellation`）、模型校验与随后的发送由调用方做。

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::storage::db::thread_content;

use super::conversations_support::{messages_changed, REVISION_CONFLICT};
use super::thread_db::{self, ThreadUpdatePatch};
use super::thread_db_locked::with_thread_db_locked;
use super::types::{default_cache_epoch, thread_err};

/// 缓存边界原因（turnHistory.ts `CacheBoundaryReason` 的 `branch_resend`）。
const BOUNDARY_REASON: &str = "branch_resend";
const SEG_USER: &str = "user";
const OP: &str = "thread_branch_resend";
const JOIN_OP: &str = "thread_branch_resend.join";
const LOAD_OP: &str = "thread_branch_resend.load";
const PARSE_OP: &str = "thread_branch_resend.parse";
const ENCODE_OP: &str = "thread_branch_resend.encode";
const EPOCH_OP: &str = "thread_branch_resend.epoch";
const BOUNDARY_OP: &str = "thread_branch_resend.boundary";
const SAVE_OP: &str = "thread_branch_resend.save";
const CONFLICT_OP: &str = "thread_branch_resend.revision_conflict";
const MSG_NO_ROW: &str = "thread row missing";

/// 待提交的缓存边界（turnHistory.ts `PendingCacheBoundary`，键序同 `JSON.stringify`）。
#[derive(Serialize)]
struct PendingBoundary<'a> {
    reason: &'a str,
    #[serde(rename = "baseCacheEpoch")]
    base_cache_epoch: u64,
}

/// 截断结果：要写进备份的整条（已排序）与留下的段（原顺序）。
#[derive(Debug, PartialEq)]
pub(super) struct Cut {
    pub(super) backup: Vec<Value>,
    pub(super) kept: Vec<Value>,
}

fn str_of<'a>(segment: &'a Value, key: &str) -> &'a str {
    segment.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn int_of(segment: &Value, key: &str) -> i64 {
    segment.get(key).and_then(Value::as_i64).unwrap_or(0)
}

/// renderTurnsSegments.ts `sortSegments`：先 `seqNo`，再 `createdAt`。
fn sorted(segments: &[Value]) -> Vec<Value> {
    let mut all = segments.to_vec();
    all.sort_by_key(|segment| (int_of(segment, "seqNo"), int_of(segment, "createdAt")));
    all
}

/// 从 `user_turn_id` 那条用户段起截断；没有这条用户段为 `None`。
pub(super) fn cut(segments: &[Value], user_turn_id: &str) -> Option<Cut> {
    let user = segments.iter().find(|segment| {
        str_of(segment, "turnId") == user_turn_id && str_of(segment, "segType") == SEG_USER
    })?;
    let cut_seq = int_of(user, "seqNo");
    let kept = segments
        .iter()
        .filter(|segment| int_of(segment, "seqNo") < cut_seq)
        .cloned()
        .collect();
    Some(Cut {
        backup: sorted(segments),
        kept,
    })
}

/// `thread_messages_save` 的 `msg_count`：有 id 的段数。
fn message_count(segments: &[Value]) -> i64 {
    segments
        .iter()
        .filter(|segment| !str_of(segment, "id").is_empty())
        .count() as i64
}

pub(super) fn boundary_json(stored_epoch: u64) -> CommandResult<String> {
    let boundary = PendingBoundary {
        reason: BOUNDARY_REASON,
        base_cache_epoch: stored_epoch.max(default_cache_epoch()),
    };
    serde_json::to_string(&boundary).map_err(|e| thread_err(ENCODE_OP, e))
}

/// 锁内的整套写入（阻塞调用）。返回截没截。
pub(super) fn branch_in(
    conn: &Connection,
    thread_id: &str,
    user_turn_id: &str,
) -> CommandResult<bool> {
    let raw = thread_db::load_messages(conn, thread_id).map_err(|e| thread_err(LOAD_OP, e))?;
    let segments: Vec<Value> = serde_json::from_str(&raw).map_err(|e| thread_err(PARSE_OP, e))?;
    let Some(cut) = cut(&segments, user_turn_id) else {
        tracing::warn!(thread_id, "branch resend skipped: user segment not found");
        return Ok(false);
    };
    let backup = serde_json::to_string(&cut.backup).map_err(|e| thread_err(ENCODE_OP, e))?;
    if let Err(error) = thread_db::save_backup(conn, thread_id, &backup) {
        tracing::warn!(%error, "branch resend: backup not persisted");
    }
    let row = thread_db::get_thread(conn, thread_id)
        .map_err(|e| thread_err(EPOCH_OP, e))?
        .ok_or_else(|| thread_err(EPOCH_OP, MSG_NO_ROW))?;
    let patch = ThreadUpdatePatch {
        cache_boundary_pending: Some(boundary_json(row.cache_epoch)?),
        structure_fingerprint: Some(String::new()),
        history_trim_fingerprint: Some(String::new()),
        ..ThreadUpdatePatch::default()
    };
    thread_db::update_thread_retrying(conn, thread_id, patch)
        .map_err(|e| thread_err(BOUNDARY_OP, e))?;
    let kept = serde_json::to_string(&cut.kept).map_err(|e| thread_err(ENCODE_OP, e))?;
    let revision = thread_content::revision(conn, thread_id).map_err(|e| thread_err(SAVE_OP, e))?;
    let count = message_count(&cut.kept);
    thread_db::save_messages_retrying(conn, thread_id, &kept, count, Some(revision))
        .map_err(|e| thread_err(SAVE_OP, e))?
        .ok_or_else(|| thread_err(CONFLICT_OP, REVISION_CONFLICT))?;
    Ok(true)
}

/// 从 `user_turn_id` 那一轮起截断并留好缓存边界；回 `false` 表示没有这条用户段、什么也没写。
pub(crate) async fn branch_from(
    state: &AppState,
    thread_id: &str,
    user_turn_id: &str,
) -> CommandResult<bool> {
    let token = state.issue_account_scope_token();
    let (id, turn) = (thread_id.to_owned(), user_turn_id.to_owned());
    let cut = with_thread_db_locked(state, token.as_ref(), OP, JOIN_OP, move |conn| {
        branch_in(conn, &id, &turn)
    })
    .await?;
    if cut {
        messages_changed(thread_id);
    }
    Ok(cut)
}

#[cfg(test)]
#[path = "thread_branch_host_tests.rs"]
mod tests;
