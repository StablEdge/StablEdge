//! sidecar 生命周期订阅（与 Me 的约定第 4 条）。通用层不认识任何组件，组件的适配
//! （如 Me 的 `#[cfg(feature = "me")]`）在这里订阅，收到 `Ready`/`ComponentReady` 时接上，收到
//! `Restarting`/`Stopped` 时撤下。
//!
//! 观察者在发事件的任务里同步调用，要快、不能阻塞；要做慢活就自己 spawn。

#[cfg(not(test))]
use std::sync::Mutex;
use std::sync::{Arc, RwLock};

use serde_json::{Map, Value};

use super::rpc::SidecarRpc;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum LifecycleEvent {
    /// 握手完成。`components` 是 `ready` 帧里各组件的 start 报告。
    Ready {
        generation: u64,
        components: Map<String, Value>,
    },
    /// 组件 start 超时后跑完，补报一次。
    ComponentReady {
        generation: u64,
        name: String,
        report: Value,
    },
    /// 自动重启第 `attempt` 次（由 sidecar 管理器发；不自动重启时只会有 `Stopped`）。
    Restarting { attempt: u32 },
    /// 这一代管道断了。`code` 是关的原因（`PIPE_PEER_GONE`、`PIPE_PROTOCOL_ERROR`、心跳超时的
    /// `PIPE_TIMEOUT` 等）。
    Stopped {
        generation: u64,
        code: String,
        message: String,
    },
}

pub(crate) type Observer = Arc<dyn Fn(&LifecycleEvent) + Send + Sync>;

static OBSERVERS: RwLock<Vec<Observer>> = RwLock::new(Vec::new());

/// 当前句柄的槽位。
#[cfg(not(test))]
fn with_current<T>(f: impl FnOnce(&mut Option<SidecarRpc>) -> T) -> T {
    static CURRENT: Mutex<Option<SidecarRpc>> = Mutex::new(None);
    f(&mut CURRENT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()))
}

/// 单测里按线程隔离：每个用例一个线程，`#[tokio::test]` 默认是单线程运行时，用例装的
/// 假 sidecar 互不覆盖。
#[cfg(test)]
fn with_current<T>(f: impl FnOnce(&mut Option<SidecarRpc>) -> T) -> T {
    thread_local! {
        static CURRENT: std::cell::RefCell<Option<SidecarRpc>> = const { std::cell::RefCell::new(None) };
    }
    CURRENT.with(|slot| f(&mut slot.borrow_mut()))
}

pub(crate) fn subscribe(observer: Observer) {
    OBSERVERS
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .push(observer);
}

/// 当前这一代、还活着的句柄。
pub(crate) fn current() -> Option<SidecarRpc> {
    with_current(|slot| slot.clone()).filter(SidecarRpc::is_alive)
}

pub(crate) fn emit(event: &LifecycleEvent) {
    // 先拷一份再调，观察者里再订阅也不会死锁。
    let observers = OBSERVERS
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    for observer in observers {
        observer(event);
    }
}

pub(super) fn install(rpc: SidecarRpc) {
    with_current(|slot| *slot = Some(rpc));
}

/// 只撤下同一代的句柄：新一代已经装上时不动它。
pub(super) fn retire(generation: u64) {
    with_current(|slot| {
        if slot.as_ref().map(SidecarRpc::generation) == Some(generation) {
            *slot = None;
        }
    });
}
