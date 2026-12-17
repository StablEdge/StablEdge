//! 跨对话插话：`conversation(action="send"|"reply", delivery="steer")`。
//!
//! 信照常先落库（[`super::service`]），再按单条认领、投进收件对话正在运行的那条桌面流：
//!
//! 1. 收件对话在本进程有 `Streaming` 状态的桌面流（`state.stream_abort`）才尝试；headless、渠道轮、
//!    已在停止中的流一律回落为排队（`steer_fallback` 说明原因）。
//! 2. 只认领这一条（`psteer_` 前缀的认领 id，租约 [`STEER_LEASE_MS`]）：别的窗口认领不到它，
//!    普通来信轮也不会重复送。
//! 3. 先登记 `认领 id → 流`，再经宿主命令同一条转发通道投给 sidecar `POST /api/v1/agent/steer`
//!    （`kind="peer"`）。sidecar 不收就立即释放并广播，按普通来信送。
//! 4. sidecar 在工具 → 思考之间注入后外发 `midround_delivery_applied`（`system_origin=peer_message`，
//!    `delivery_id` 就是认领 id）；宿主转发这一帧或收尾账本里带它时按认领 id 结算为已送达
//!    （[`mark_applied`]，幂等）。流结束仍没送达的（这一轮不接插话、注入前就停了）在
//!    [`stream_ended`] 释放并广播，排队等下一轮。
//!
//! 进程退出时登记表随之丢失：租约到期后这几条重新可认领，按普通来信送（至多晚 [`STEER_LEASE_MS`]）。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use rusqlite::{Connection, Transaction, TransactionBehavior};
use serde_json::{json, Value};

use super::format;
use super::inbox;
use super::service::{self, PeerError};
use super::types::{codes, steer_fallback, PeerMessageView, STATUS_QUEUED};
use crate::commands::agent::steer::post_peer_steer;
use crate::state::{ActiveStreamStatus, AppState};
use crate::storage::db::open_user_db;
use crate::storage::db::peer_message as store;

/// 插话认领 id 的前缀；sidecar 收件箱与轮中送达帧的 `delivery_id` 都用它。
pub const STEER_CLAIM_PREFIX: &str = "psteer_";
/// 插话认领的租约：覆盖一轮最长的运行时间；流结束时按登记表立即结算，不等它到期。
pub const STEER_LEASE_MS: i64 = 30 * 60_000;
/// 投给 sidecar 的来源（`steer_routes.UserSteerRequest.kind`）。
const SIDECAR_KIND_PEER: &str = "peer";
/// sidecar 判定同一认领 id 已注入过时的结果（`user_steer.OUTCOME_ALREADY_APPLIED`）。
const OUTCOME_ALREADY_APPLIED: &str = "already_applied";

/// 一次插话的结局：插进了运行中的轮，或回落为排队（附原因码）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SteerOutcome {
    Steered,
    Queued(&'static str),
}

/// 等待 sidecar 注入的一次插话认领。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SteerClaim {
    pub claim_id: String,
    pub thread_id: String,
    pub stream_id: String,
    pub user_root: PathBuf,
}

static CLAIMS: LazyLock<Mutex<HashMap<String, SteerClaim>>> = LazyLock::new(Mutex::default);

fn claims() -> std::sync::MutexGuard<'static, HashMap<String, SteerClaim>> {
    CLAIMS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn register(claim: SteerClaim) {
    claims().insert(claim.claim_id.clone(), claim);
}

/// 取走一次认领；已结算过（或从没登记）时为 `None`，所以每次认领只结算一次。
pub(crate) fn take(claim_id: &str) -> Option<SteerClaim> {
    claims().remove(claim_id)
}

/// 取走登记在这条流上的全部认领。
pub(crate) fn take_stream(stream_id: &str) -> Vec<SteerClaim> {
    let mut map = claims();
    let ids: Vec<String> = map
        .values()
        .filter(|claim| claim.stream_id == stream_id)
        .map(|claim| claim.claim_id.clone())
        .collect();
    ids.iter().filter_map(|id| map.remove(id)).collect()
}

/// 只认领 `message_id` 这一条：必须发往 `to_thread_id`、仍在排队且没有有效租约。
pub fn claim_one(
    conn: &Connection,
    to_thread_id: &str,
    message_id: &str,
    now_ms: i64,
) -> Result<Option<(String, PeerMessageView)>, PeerError> {
    let db_err = |error: rusqlite::Error| PeerError::new(codes::STORE_FAILED, error.to_string());
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate).map_err(db_err)?;
    let Some(row) = store::get(&tx, message_id).map_err(db_err)? else {
        return Ok(None);
    };
    let leased = row.lease_until_ms.is_some_and(|until| until > now_ms);
    if row.to_thread_id != to_thread_id || row.status != STATUS_QUEUED || leased {
        return Ok(None);
    }
    let claim_id = format!("{STEER_CLAIM_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let ids = [row.id.clone()];
    store::lease(&tx, &ids, &claim_id, now_ms + STEER_LEASE_MS).map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(Some((claim_id, service::view(&row))))
}

/// 结算一次认领：送达标记 delivered；没送达就释放租约并广播（负责的窗口按普通来信认领）。
pub(crate) fn settle_now(claim: &SteerClaim, delivered: bool) {
    let now = chrono::Utc::now().timestamp_millis();
    let (thread_id, claim_id) = (&claim.thread_id, &claim.claim_id);
    match inbox::settle(&claim.user_root, thread_id, claim_id, delivered, now) {
        Ok(settled) => tracing::info!(
            event = "peer_steer_settled",
            claim_id = %claim_id,
            delivered,
            settled,
            "peer steer settled"
        ),
        Err(error) => tracing::warn!(
            claim_id = %claim_id,
            code = error.code,
            "peer steer settle failed: {}",
            error.message
        ),
    }
}

fn settle_in_background(claim: SteerClaim, delivered: bool) {
    crate::runtime::spawn_blocking(move || settle_now(&claim, delivered));
}

/// 宿主转发了 `delivery_id = claim_id` 的 peer 送达帧（或收尾账本带着它）：结算为已送达。幂等。
pub fn mark_applied(claim_id: &str) {
    if let Some(claim) = take(claim_id) {
        settle_in_background(claim, true);
    }
}

/// 桌面流结束（任何结局）：这条流上还没送达的插话释放回队列。
pub fn stream_ended(stream_id: &str) {
    for claim in take_stream(stream_id) {
        settle_in_background(claim, false);
    }
}

/// sidecar 的投递结果是否表示信已在（或已经进了）这一轮。
pub(crate) fn sidecar_took_it(data: &Value) -> bool {
    data.get("accepted").and_then(Value::as_bool) == Some(true)
        || data.get("outcome").and_then(Value::as_str) == Some(OUTCOME_ALREADY_APPLIED)
}

/// 投给 sidecar 的请求体（`steer_routes.UserSteerRequest`）。
pub(crate) fn sidecar_body(claim: &SteerClaim, view: &PeerMessageView) -> Value {
    json!({
        "thread_id": claim.thread_id,
        "steer_id": claim.claim_id,
        "text": format::render(std::slice::from_ref(view)),
        "probe": false,
        "kind": SIDECAR_KIND_PEER,
        "peer_messages": [view],
    })
}

async fn running_stream(state: &AppState, thread_id: &str) -> Option<String> {
    let streams = state.stream_abort.read().await.active_streams();
    streams
        .into_iter()
        .find(|stream| {
            stream.thread_id == thread_id && stream.status == ActiveStreamStatus::Streaming
        })
        .map(|stream| stream.stream_id)
}

async fn claim_blocking(
    user_root: PathBuf,
    to_thread_id: String,
    message_id: String,
) -> Option<(String, PeerMessageView)> {
    let job = move || {
        let conn = open_user_db(&user_root).ok()?;
        let now = chrono::Utc::now().timestamp_millis();
        claim_one(&conn, &to_thread_id, &message_id, now)
            .ok()
            .flatten()
    };
    crate::runtime::spawn_blocking(job).await.ok().flatten()
}

/// 把刚落库的 `message_id` 插进 `to_thread_id` 正在运行的轮；做不到时信留在队列里，
/// 返回回落原因（调用方照常广播 `peer_inbox_changed`）。
pub async fn try_steer(state: &AppState, to_thread_id: &str, message_id: &str) -> SteerOutcome {
    let Some(stream_id) = running_stream(state, to_thread_id).await else {
        return SteerOutcome::Queued(steer_fallback::NOT_RUNNING);
    };
    let user_root = state.user_root();
    let claimed = claim_blocking(user_root.clone(), to_thread_id.into(), message_id.into()).await;
    let Some((claim_id, view)) = claimed else {
        return SteerOutcome::Queued(steer_fallback::ALREADY_CLAIMED);
    };
    let claim = SteerClaim {
        claim_id,
        thread_id: to_thread_id.to_owned(),
        stream_id,
        user_root,
    };
    // 先登记再投递：sidecar 可能在投递返回之前就注入并外发了送达帧。
    register(claim.clone());
    let posted = post_peer_steer(state, sidecar_body(&claim, &view));
    let fallback = match posted.await {
        Ok(data) if sidecar_took_it(&data) => return SteerOutcome::Steered,
        Ok(_) => steer_fallback::REJECTED,
        Err(error) => {
            tracing::warn!(claim_id = %claim.claim_id, "peer steer post failed: {error}");
            steer_fallback::UNAVAILABLE
        }
    };
    if let Some(claim) = take(&claim.claim_id) {
        let _ = crate::runtime::spawn_blocking(move || settle_now(&claim, false)).await;
    }
    SteerOutcome::Queued(fallback)
}

#[cfg(test)]
#[path = "steer_tests.rs"]
mod tests;
