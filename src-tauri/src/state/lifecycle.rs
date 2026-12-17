//! sidecar 生命周期写入的**唯一收敛点**。
//!
//! 业务态 [`SidecarLifecycle`] 与 panic hook 全局缓存
//! ([`crate::crash::record_lifecycle`]) 必须在同一调用点同步推进。否则任意
//! 一条"重置 / 推进 lifecycle"路径漏写 crash 缓存，宿主在该路径与下一次正
//! 式 ready/failed 之间 panic 时，报告里的 `lifecycle` 字段会落后于真实状态。
//!
//! 本模块同时提供 [`emit_sidecar_ready`] / [`emit_sidecar_failed`] 两个 emit
//! 包装：调用方拿到的"先写 lifecycle 再 emit 事件"语义在这里收敛，外部不
//! 允许直接写 lifecycle handle 或者直接 emit 事件后再补 lifecycle。事件经宿主事件口
//! （`crate::host::emit`）发出，图形版与纯终端同一条路（方案 C 1c）。
//!
//! 静态门禁 [`crate::state::module_invariants`]
//! `state_lifecycle_writes_go_through_set_lifecycle_snapshot` 守住"业务路径
//! 不得拿 lifecycle 写锁"这条不变量——本文件的
//! `*lifecycle.write().await = snapshot.clone();` 是唯一允许行。

use crate::ipc::constants::events as ipc_events;
use crate::ipc::payloads::{SidecarFailedPayload, SidecarReadyPayload, SidecarRestartingPayload};
use crate::state::sidecar_lifecycle::SidecarLifecycle;
use std::sync::Arc;
use tokio::sync::RwLock;

/// 同步推进 sidecar 生命周期：业务态 + crash 全局快照。
///
/// **不变量**（评审 §1 修正）：业务态 [`SidecarLifecycle`] 与 panic hook
/// 全局缓存 ([`crate::crash::record_lifecycle`]) 必须在同一调用点同步推进。
/// 否则任意一条"重置 / 推进 lifecycle"路径漏写 crash 缓存，宿主在该路径
/// 与下一次正式 ready/failed 之间 panic 时，报告里的 `lifecycle` 字段会
/// 落后于真实状态——例如 `start_sidecar_runtime` 把业务态重置为
/// `Unknown` 但忘了同步 crash 缓存，重启期间 panic 会拿到上一次成功
/// `Ready` 的旧 generation，诊断会被误导。
///
/// 调用方约束：`state` 模块内所有对 `lifecycle*.write()` 的赋值都必须经
/// 此 helper，不允许业务路径裸写。这条不变量由
/// [`crate::state::module_invariants`] 的
/// `state_lifecycle_writes_go_through_set_lifecycle_snapshot` 静态扫描测试
/// 守护。
pub(super) async fn set_lifecycle_snapshot(
    lifecycle: &Arc<RwLock<SidecarLifecycle>>,
    snapshot: SidecarLifecycle,
) {
    *lifecycle.write().await = snapshot.clone();
    crate::crash::record_lifecycle(snapshot);
}

pub(super) async fn emit_sidecar_ready(lifecycle: &Arc<RwLock<SidecarLifecycle>>, generation: u64) {
    set_lifecycle_snapshot(lifecycle, SidecarLifecycle::ready(generation)).await;
    if let Err(e) = crate::host::emit(
        ipc_events::SIDECAR_READY,
        SidecarReadyPayload {
            generation,
            version: None,
            pid: None,
        },
    ) {
        tracing::warn!("Failed to emit {}: {}", ipc_events::SIDECAR_READY, e);
    }
    // 全局默认安全档以 sidecar 为真相源：每次就绪（启动、重启）读一次（手机安全档契约 §7.11）。
    crate::thread_safety::global::spawn_refresh();
}

/// 上一代意外退出、宿主开始自动重启。
pub(super) async fn emit_sidecar_restarting(
    lifecycle: &Arc<RwLock<SidecarLifecycle>>,
    attempt: u32,
) {
    set_lifecycle_snapshot(lifecycle, SidecarLifecycle::restarting(attempt)).await;
    if let Err(e) = crate::host::emit(
        ipc_events::SIDECAR_RESTARTING,
        SidecarRestartingPayload { attempt },
    ) {
        tracing::warn!("Failed to emit {}: {}", ipc_events::SIDECAR_RESTARTING, e);
    }
    // 宿主内组件（Me 适配层等）经管道生命周期订阅撤下旧句柄、显示「重启中」。
    crate::sidecar::pipe::lifecycle::emit(
        &crate::sidecar::pipe::lifecycle::LifecycleEvent::Restarting { attempt },
    );
}

pub(super) async fn emit_sidecar_failed(
    lifecycle: &Arc<RwLock<SidecarLifecycle>>,
    code: impl Into<String>,
    message: impl Into<String>,
    retryable: bool,
) {
    let code = code.into();
    let message = message.into();
    set_lifecycle_snapshot(
        lifecycle,
        SidecarLifecycle::failed(code.clone(), message.clone(), retryable),
    )
    .await;
    if let Err(e) = crate::host::emit(
        ipc_events::SIDECAR_FAILED,
        SidecarFailedPayload {
            code,
            message,
            retryable,
        },
    ) {
        tracing::warn!("Failed to emit {}: {}", ipc_events::SIDECAR_FAILED, e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 评审 §1 修正回归：`set_lifecycle_snapshot` 必须同时推进**本地业务态**
    /// 与 [`crate::crash`] 全局缓存。
    ///
    /// 测试三条状态：`Ready` / `Failed` / `Unknown`。每条都先调用 helper 推进，
    /// 然后从 `crate::crash::current_lifecycle()` 读出最新值断言一致。这是
    /// "重启 sidecar 时 panic 不会拿到旧 Ready"那条诊断不变量的最小行为级
    /// 锁——`start_sidecar_runtime` 入口的 `set_lifecycle_snapshot(Unknown)`
    /// 也共享同一条 helper 路径，本测试覆盖即等价覆盖。
    #[tokio::test]
    // 评审 §1 修正：本测试用 `crash::TEST_LIFECYCLE_MUTEX`（`std::sync::Mutex`）
    // 串行化对 process-global `crash::LIFECYCLE_SNAPSHOT` 的"写 → 立即断言"
    // 序列。clippy `await_holding_lock` 默认警告"持同步锁跨 await 易死锁"，
    // 但本测试内部 await 的全部是 `Arc<RwLock<SidecarLifecycle>>` 的写锁
    // （crash::record_lifecycle / set_lifecycle_snapshot helper），其 critical
    // section 都在几微秒级，不会有跨任务等待。同一把锁也被 crash.rs 的同步
    // 测试 `lifecycle_snapshot_record_then_read_round_trip` 复用，因此不能换
    // 成 `tokio::sync::Mutex`。这条 allow 仅作用于本测试函数。
    #[allow(clippy::await_holding_lock)]
    async fn set_lifecycle_snapshot_propagates_to_crash_global_cache() {
        let _guard = crate::crash::TEST_LIFECYCLE_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let handle = Arc::new(RwLock::new(SidecarLifecycle::unknown()));

        set_lifecycle_snapshot(&handle, SidecarLifecycle::ready(28091)).await;
        match handle.read().await.clone() {
            SidecarLifecycle::Ready { generation } => assert_eq!(generation, 28091),
            other => panic!("expected Ready, got {other:?}"),
        }
        match crate::crash::current_lifecycle() {
            SidecarLifecycle::Ready { generation } => assert_eq!(generation, 28091),
            other => panic!("crash cache expected Ready, got {other:?}"),
        }

        set_lifecycle_snapshot(&handle, SidecarLifecycle::failed("CODE_X", "boom", false)).await;
        match crate::crash::current_lifecycle() {
            SidecarLifecycle::Failed {
                code,
                message,
                retryable,
            } => {
                assert_eq!(code, "CODE_X");
                assert_eq!(message, "boom");
                assert!(!retryable);
            }
            other => panic!("crash cache expected Failed, got {other:?}"),
        }

        set_lifecycle_snapshot(&handle, SidecarLifecycle::unknown()).await;
        match crate::crash::current_lifecycle() {
            SidecarLifecycle::Unknown => {}
            other => panic!("crash cache expected Unknown, got {other:?}"),
        }
    }

    /// 方案 C 1c：ready / failed 改经宿主事件口发出，事件名与负载形状与改造前一致，并推进
    /// 业务态。同步测试里起一个当前线程运行时：回环上下文只对本线程生效，`crash` 全局缓存的
    /// 锁也就不用跨 await 持有。
    #[test]
    fn emit_helpers_send_name_and_payload_through_host() {
        use crate::host::events::EmitTarget;
        use crate::host::test_support::{install_loopback, LoopbackEvents};
        let _guard = crate::crash::TEST_LIFECYCLE_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let events = Arc::new(LoopbackEvents::default());
        let _host = install_loopback(events.clone());
        let handle = Arc::new(RwLock::new(SidecarLifecycle::unknown()));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("runtime");

        runtime.block_on(emit_sidecar_ready(&handle, 28091));
        assert!(matches!(
            runtime.block_on(async { handle.read().await.clone() }),
            SidecarLifecycle::Ready { generation: 28091 }
        ));
        runtime.block_on(emit_sidecar_restarting(&handle, 2));
        assert!(matches!(
            runtime.block_on(async { handle.read().await.clone() }),
            SidecarLifecycle::Restarting { attempt: 2 }
        ));
        runtime.block_on(emit_sidecar_failed(&handle, "CODE_X", "boom", true));

        let ready = serde_json::json!({ "generation": 28091 });
        let restarting = serde_json::json!({ "attempt": 2 });
        let failed = serde_json::json!({ "code": "CODE_X", "message": "boom", "retryable": true });
        assert_eq!(
            events.sent(),
            vec![
                (EmitTarget::All, ipc_events::SIDECAR_READY.to_owned(), ready),
                (
                    EmitTarget::All,
                    ipc_events::SIDECAR_RESTARTING.to_owned(),
                    restarting
                ),
                (
                    EmitTarget::All,
                    ipc_events::SIDECAR_FAILED.to_owned(),
                    failed
                ),
            ]
        );
        assert!(matches!(
            crate::crash::current_lifecycle(),
            SidecarLifecycle::Failed {
                retryable: true,
                ..
            }
        ));
    }
}
