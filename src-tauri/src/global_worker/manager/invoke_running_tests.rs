//! 宿主通知拿槽位锁的单测（不起真进程）：用 `Mutex<FakeWorker>` 代替进程槽位，
//! "正在跑的调用" 是一个拿着锁永远挂起的 future（模拟插件挂起等用户点「继续」）。
//!
//! - 链路：前端断开 / 停止 → 挂起的 invoke future 被丢弃或中止 → 锁释放 → turn_end 送达。
//! - 超时：锁被占用超过上限时 turn_end 在上限左右返回 `PLUGIN_WORKER_SLOT_BUSY` 且未送达；
//!   锁空闲时正常送达。用短超时注入，测试不真等 3 秒。

use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::future::{AbortHandle, Abortable};
use tokio::sync::{oneshot, Mutex};

use super::{lock_slot, slot_lock_timeout};
use crate::plugin_worker::codes::PLUGIN_WORKER_SLOT_BUSY;
use crate::plugin_worker::control::{
    METHOD_RESUME, METHOD_STATUS, METHOD_TURN_END, TURN_END_LOCK_TIMEOUT,
};

/// 测试注入的短超时，代替生产的 [`TURN_END_LOCK_TIMEOUT`]。
const SHORT_LOCK_TIMEOUT: Duration = Duration::from_millis(150);
/// 返回时间的宽限：调度抖动下仍应远小于生产超时。
const RETURN_SLACK: Duration = Duration::from_millis(1_500);
/// 等待"锁释放后通知送达"的上限；正常情况下几乎立即完成。
const DELIVERY_DEADLINE: Duration = Duration::from_secs(2);

/// 进程槽位的替身：只记录收到的方法名。
#[derive(Default)]
struct FakeWorker {
    received: Vec<String>,
}

type Slot = Arc<Mutex<FakeWorker>>;

/// 与 `invoke_running_plugin` 同一口径：按方法取锁上限，拿到锁才"发"出去。
async fn send_host(
    slot: &Slot,
    method: &str,
    lock_timeout: Option<Duration>,
) -> Result<(), String> {
    let mut worker = lock_slot(slot.as_ref(), lock_timeout).await?;
    worker.received.push(method.to_owned());
    Ok(())
}

/// 正在跑的插件调用：拿到槽位锁后通知调用方，然后永远挂起（等用户点「继续」）。
async fn suspended_invoke(slot: Slot, locked: oneshot::Sender<()>) {
    let _guard = slot.lock().await;
    let _ = locked.send(());
    std::future::pending::<()>().await;
}

async fn received(slot: &Slot) -> Vec<String> {
    slot.lock().await.received.clone()
}

#[test]
fn only_turn_end_has_a_slot_lock_timeout() {
    assert_eq!(TURN_END_LOCK_TIMEOUT, Duration::from_secs(3));
    assert_eq!(
        slot_lock_timeout(METHOD_TURN_END),
        Some(TURN_END_LOCK_TIMEOUT)
    );
    assert_eq!(slot_lock_timeout(METHOD_STATUS), None);
    assert_eq!(slot_lock_timeout(METHOD_RESUME), None);
    assert_eq!(slot_lock_timeout("pc.click"), None);
}

/// 前端断开：承载 invoke 的任务被中止（future 被丢弃）→ 锁释放 → turn_end 送达。
#[tokio::test]
async fn dropping_suspended_invoke_releases_slot_for_turn_end() {
    let slot: Slot = Arc::default();
    let (locked_tx, locked_rx) = oneshot::channel();
    let invoke = tokio::spawn(suspended_invoke(slot.clone(), locked_tx));
    locked_rx.await.expect("invoke holds the slot lock");
    assert!(
        slot.try_lock().is_err(),
        "suspended invoke must hold the slot"
    );

    invoke.abort();
    assert!(invoke.await.unwrap_err().is_cancelled());

    let delivered = tokio::time::timeout(
        DELIVERY_DEADLINE,
        send_host(&slot, METHOD_TURN_END, slot_lock_timeout(METHOD_TURN_END)),
    )
    .await
    .expect("turn_end must not hang once the invoke is dropped");
    assert_eq!(delivered, Ok(()));
    assert_eq!(received(&slot).await, [METHOD_TURN_END]);
}

/// 停止：broker 以 `Abortable` 包住 invoke，`cancel` 触发 AbortHandle → future 被丢弃
/// → 锁释放 → 已在等锁的 turn_end 随即送达。
#[tokio::test]
async fn aborting_suspended_invoke_unblocks_pending_turn_end() {
    let slot: Slot = Arc::default();
    let (locked_tx, locked_rx) = oneshot::channel();
    let (abort_handle, abort_registration) = AbortHandle::new_pair();
    let invoke = tokio::spawn(Abortable::new(
        suspended_invoke(slot.clone(), locked_tx),
        abort_registration,
    ));
    locked_rx.await.expect("invoke holds the slot lock");

    // turn_end 先开始等锁（生产超时 3 秒），随后用户点停止。
    let turn_end = tokio::spawn({
        let slot = slot.clone();
        async move { send_host(&slot, METHOD_TURN_END, slot_lock_timeout(METHOD_TURN_END)).await }
    });
    tokio::time::sleep(SHORT_LOCK_TIMEOUT).await;
    assert!(
        !turn_end.is_finished(),
        "turn_end must wait while invoke holds the slot"
    );

    let stopped_at = Instant::now();
    abort_handle.abort();
    assert!(
        invoke.await.unwrap().is_err(),
        "invoke future must be aborted"
    );

    let delivered = tokio::time::timeout(DELIVERY_DEADLINE, turn_end)
        .await
        .expect("turn_end must finish once the invoke is aborted")
        .unwrap();
    assert_eq!(delivered, Ok(()));
    assert!(
        stopped_at.elapsed() < TURN_END_LOCK_TIMEOUT,
        "turn_end must be delivered on release, not after the lock timeout"
    );
    assert_eq!(received(&slot).await, [METHOD_TURN_END]);
}

/// 锁一直被挂起的调用占着：turn_end 在超时值左右返回 SLOT_BUSY，且没有送达。
#[tokio::test]
async fn turn_end_gives_up_when_slot_stays_busy() {
    let slot: Slot = Arc::default();
    let (locked_tx, locked_rx) = oneshot::channel();
    let invoke = tokio::spawn(suspended_invoke(slot.clone(), locked_tx));
    locked_rx.await.expect("invoke holds the slot lock");

    let started = Instant::now();
    let result = send_host(&slot, METHOD_TURN_END, Some(SHORT_LOCK_TIMEOUT)).await;
    let elapsed = started.elapsed();
    assert_eq!(result, Err(PLUGIN_WORKER_SLOT_BUSY.to_owned()));
    assert!(
        elapsed >= SHORT_LOCK_TIMEOUT,
        "returned too early: {elapsed:?}"
    );
    assert!(
        elapsed < SHORT_LOCK_TIMEOUT + RETURN_SLACK,
        "returned too late: {elapsed:?}"
    );

    invoke.abort();
    let _ = invoke.await;
    assert!(
        received(&slot).await.is_empty(),
        "turn_end must not be delivered"
    );
}

/// 锁空闲：turn_end 立即拿到锁并送达，不等超时。
#[tokio::test]
async fn turn_end_is_delivered_when_slot_is_free() {
    let slot: Slot = Arc::default();
    let started = Instant::now();
    let result = send_host(&slot, METHOD_TURN_END, Some(SHORT_LOCK_TIMEOUT)).await;
    assert_eq!(result, Ok(()));
    assert!(started.elapsed() < SHORT_LOCK_TIMEOUT);
    assert_eq!(received(&slot).await, [METHOD_TURN_END]);
}

/// 不带上限（其余宿主方法）时仍按原语义一直等到锁释放。
#[tokio::test]
async fn untimed_lock_waits_for_release() {
    let slot: Slot = Arc::default();
    let guard = slot.clone().lock_owned().await;
    let waiter = tokio::spawn({
        let slot = slot.clone();
        async move { send_host(&slot, METHOD_STATUS, None).await }
    });
    tokio::time::sleep(SHORT_LOCK_TIMEOUT * 2).await;
    assert!(!waiter.is_finished(), "untimed lock must keep waiting");
    drop(guard);
    let result = tokio::time::timeout(DELIVERY_DEADLINE, waiter)
        .await
        .expect("waiter finishes after release")
        .unwrap();
    assert_eq!(result, Ok(()));
    assert_eq!(received(&slot).await, [METHOD_STATUS]);
}
