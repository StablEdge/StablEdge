//! 单测用的宿主假实现（只在 `cfg(test)` 编译）：发出去的事件回环给本进程订阅方，
//! 供宿主层与业务模块（桥、渠道、手机）的单测注入。
//!
//! 注入只对当前线程生效（见 [`super::context::install_for_test`]），所以要在同一线程上
//! 发事件、收事件；不要依赖后台任务里再取上下文。

use super::bus::BridgeBus;
use super::constants::HOST_SUBSCRIPTION_CAPACITY;
use super::context::{install_for_test, HostContext, HostStateSource, TestContextGuard};
use super::events::{EmitTarget, HostEmitError, HostEvents, HostSubscription};
use super::paths::{HostPaths, IdentifierDirs};
use crate::state::AppState;
use serde_json::Value;
use std::any::Any;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// 发出的每条事件：目标、事件名、负载。
pub(crate) type Sent = Vec<(EmitTarget, String, Value)>;

/// 回环事件：`All` / `Bridge` 送给本进程订阅方，`Window` 只记录；每条都记下来。
pub(crate) struct LoopbackEvents {
    bus: BridgeBus,
    capacity: usize,
    sent: Mutex<Sent>,
}

impl LoopbackEvents {
    /// 每个订阅自带 `capacity` 条缓冲（测 `Lagged` 时调小）。
    pub(crate) fn with_capacity(capacity: usize) -> Self {
        Self {
            bus: BridgeBus::default(),
            capacity,
            sent: Mutex::default(),
        }
    }

    pub(crate) fn sent(&self) -> Sent {
        self.sent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
}

impl Default for LoopbackEvents {
    fn default() -> Self {
        Self::with_capacity(HOST_SUBSCRIPTION_CAPACITY)
    }
}

impl HostEvents for LoopbackEvents {
    fn emit(&self, target: EmitTarget, event: &str, payload: Value) -> Result<(), HostEmitError> {
        if !matches!(target, EmitTarget::Window(_)) {
            self.bus.publish(event, &payload);
        }
        self.sent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push((target, event.to_owned(), payload));
        Ok(())
    }

    fn subscribe(&self, event: &str) -> HostSubscription {
        let (sender, receiver) = tokio::sync::broadcast::channel(self.capacity);
        let id = self.bus.attach(event, sender);
        let bus = self.bus.clone();
        let detached = event.to_owned();
        HostSubscription::new(receiver, Box::new(move || bus.detach(&detached, id)))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

/// 没有任何目录的路径实现。
pub(crate) struct NoPaths;

impl HostPaths for NoPaths {
    fn resource_dir(&self) -> Option<PathBuf> {
        None
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        None
    }

    fn identifier_dirs(&self) -> IdentifierDirs {
        IdentifierDirs::default()
    }
}

/// `AppState` 一直没就绪。
pub(crate) struct NotReady;

impl HostStateSource for NotReady {
    fn state(&self) -> Option<&AppState> {
        None
    }
}

/// 在当前线程注入回环上下文；守卫丢弃即恢复。
pub(crate) fn install_loopback(events: Arc<LoopbackEvents>) -> TestContextGuard {
    install_for_test(HostContext::new(
        events,
        Arc::new(NoPaths),
        Arc::new(NotReady),
    ))
}
