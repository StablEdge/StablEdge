//! 手机放宽的到期（docs/mode/手机安全档契约.md §10.2）。
//!
//! 一个常驻任务：睡到缓存里最早的 `expires_at`，醒来对所有已到期行执行
//! `write(Expire, Host, expired)`，再睡到下一个。每次 `write` 后 [`reschedule`] 叫醒它重算。
//! 发送前检查见 [`expire_if_due`]。
use std::sync::LazyLock;
use std::time::Duration;

use tokio::sync::Notify;

use crate::state::AppState;

use super::write::{now_ms, write, write_locked, WriteOp, WriteRequest};
use super::{with_cache, Initiator, Reason, WRITE_LOCK};

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
/// 没有待到期行时也定期醒来一次（换账号后缓存重载、系统休眠等都能自愈）。
const IDLE_RECHECK: Duration = Duration::from_secs(10 * 60);

pub(crate) fn reschedule() {
    WAKE.notify_one();
}

fn due_rows(state: &AppState, now: i64) -> (Vec<String>, Option<i64>) {
    with_cache(state, |cache| {
        let mut due = Vec::new();
        let mut next = None::<i64>;
        for (id, row) in &cache.rows {
            let Some(at) = row.expires_at else { continue };
            if at <= now {
                due.push(id.clone());
            } else {
                next = Some(next.map_or(at, |n| n.min(at)));
            }
        }
        due.sort();
        (due, next)
    })
}

fn expire_request(thread_id: String) -> WriteRequest {
    WriteRequest {
        thread_id,
        op: WriteOp::Expire,
        initiator: Initiator::Host,
        reason: Reason::Expired,
        mobile: None,
    }
}

/// 清掉所有已到期的行（每条广播一次 `expired`），返回下一次到期时刻。
pub(crate) async fn sweep(state: &AppState) -> Option<i64> {
    let (due, _) = due_rows(state, now_ms());
    if !due.is_empty() {
        let _guard = WRITE_LOCK.lock().await;
        for id in due {
            if let Err(error) = write_locked(state, &expire_request(id.clone())) {
                tracing::warn!(target: "thread_safety", ?error, thread_id = %id, "expire failed");
            }
        }
    }
    due_rows(state, now_ms()).1
}

/// 常驻到期任务；`AppState` 经 [`crate::host::app_state`] 取（调用方须在 `AppState` 就绪后调用）。
pub(crate) fn spawn() {
    crate::runtime::spawn_background(async move {
        let state = crate::host::app_state();
        loop {
            let next = sweep(state).await;
            let wait = next.map_or(IDLE_RECHECK, |at| {
                Duration::from_millis((at - now_ms()).max(0) as u64).min(IDLE_RECHECK)
            });
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = WAKE.notified() => {}
            }
        }
    });
}

/// 发送前检查：该对话的手机放宽已到期就同步清掉，这一轮按全局执行。
pub(crate) async fn expire_if_due(state: &AppState, thread_id: &str) {
    let now = now_ms();
    let due = with_cache(state, |cache| {
        cache
            .rows
            .get(thread_id)
            .and_then(|row| row.expires_at)
            .is_some_and(|at| at <= now)
    });
    if due {
        if let Err(error) = write(state, expire_request(thread_id.to_owned())).await {
            tracing::warn!(target: "thread_safety", ?error, thread_id, "expire before send failed");
        }
    }
}
