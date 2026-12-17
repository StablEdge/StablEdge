//! 注册流槽撞上同对话旧槽时的判活回收（Q-286-3）。
//!
//! 旧槽按 [`classify_busy`] 分三档：已死的直接回收；疑似僵死的先走 [`abort_slot`]
//! 中止并等清理（上限 `defaults::ABORT_COMPLETION_WAIT_SECS`），槽还在再强制回收；
//! 活着的原样返回 `ThreadBusy`，由调用方报 `AGENT_THREAD_STREAM_ACTIVE`。
//! 回收后**最多重新注册一次**，再撞上就按活着处理，不会循环。
//!
//! 强制回收前先给旧槽 `tx.send(true)`：旧任务若卡在开轮读写库等不可中止的 await 上，
//! 恢复后会在发 sidecar 请求前的 `check_abort!` 处看到中止并退出，不会再去请求 sidecar
//! 把新流顶掉。旧任务晚到的注销按旧 `session_id` 比对，删不到新槽。

use std::time::Duration;

use crate::commands::error::SerializableError;
use crate::state::{
    classify_busy, ActiveStreamView, BusyVerdict, ReclaimPolicy, ReclaimReason,
    RegisterStreamResult, SidecarIdentity, StreamAbortSlot, StreamRegistry,
};

use super::abort::abort_slot;
use super::constants::{agent_codes, stream_reclaim};
use super::stream_release::{release_and_announce, IdleAnnouncer};

const RECLAIM_LOG_TARGET: &str = "stabledge::agent_stream_reclaim";

type Registry = tokio::sync::RwLock<StreamRegistry>;

pub(super) const RECLAIM_POLICY: ReclaimPolicy = ReclaimPolicy {
    terminal_grace_ms: stream_reclaim::STALE_TERMINAL_GRACE_MS,
    silence_limit_ms: stream_reclaim::STALE_SILENCE_LIMIT_MS,
};

/// 终结帧转发后等 sidecar 断开连接的截止时刻；读循环超过它就退出。
pub(super) fn terminal_eof_deadline() -> tokio::time::Instant {
    tokio::time::Instant::now() + Duration::from_millis(stream_reclaim::TERMINAL_EOF_GRACE_MS)
}

/// 旧流确实活着（或回收后重注册又撞上）时的拒收错误。
pub(super) fn thread_busy_error(active: &ActiveStreamView) -> SerializableError {
    SerializableError::new(
        agent_codes::THREAD_STREAM_ACTIVE,
        format!(
            "thread {} already has active stream {}",
            active.thread_id, active.stream_id
        ),
    )
}

/// 注册新槽；撞上旧槽时判活，已死或僵死的回收后重新注册一次。
pub(super) async fn register_or_reclaim(
    registry: &Registry,
    slot: StreamAbortSlot,
    announce: &IdleAnnouncer,
) -> RegisterStreamResult {
    let first = registry.write().await.register(slot.clone());
    if !matches!(first, RegisterStreamResult::ThreadBusy(_)) {
        return first;
    }
    let Some(old) = registry.read().await.slot_of(&slot.thread_id) else {
        // 判活前旧槽已自行注销：直接重注册这一次。
        return registry.write().await.register(slot);
    };
    let current = SidecarIdentity {
        generation: slot.generation,
    };
    let reason = match classify_busy(&old, current, RECLAIM_POLICY) {
        BusyVerdict::Alive => return first,
        BusyVerdict::Dead(reason) => reason,
        BusyVerdict::Stale(reason) => {
            abort_slot(old.clone()).await;
            reason
        }
    };
    reclaim_slot(registry, &old, reason, announce).await;
    registry.write().await.register(slot)
}

/// 强制回收旧槽：先发中止信号，再按旧 session 注销并广播空闲；返回是否确实注销了。
pub(super) async fn reclaim_slot(
    registry: &Registry,
    old: &StreamAbortSlot,
    reason: ReclaimReason,
    announce: &IdleAnnouncer,
) -> bool {
    let _ = old.tx.send(true);
    let released = release_and_announce(registry, &old.thread_id, old.session_id, announce).await;
    tracing::warn!(
        target: RECLAIM_LOG_TARGET,
        thread_id = %old.thread_id,
        stale_stream_id = %old.stream_id,
        reason = reason.as_str(),
        released,
        "reclaimed stream slot before registering a new turn"
    );
    released
}

#[cfg(test)]
#[path = "stream_reclaim_tests.rs"]
mod tests;
