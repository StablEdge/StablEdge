//! 业务代码取宿主能力的捷径（方案 C 第 1b 步）：`AppState`、发事件、订阅事件三件事
//! 都经进程级 [`context()`]，不再经 tauri `AppHandle`。
//!
//! 契约与 tauri 对应接口一致：
//!
//! - [`app_state`] 对应 `Manager::state`：没就绪就 panic；
//! - [`try_app_state`] 对应 `Manager::try_state`；
//! - [`emit`] 对应 `Emitter::emit`（发给所有窗口与宿主内订阅方）；
//! - [`subscribe`] 对应 `Listener::listen`：收得到 `emit` 发的事件。

use super::constants::{HOST_LOG_TARGET, HOST_SUBSCRIPTION_CAPACITY};
use super::context::context;
use super::events::{HostEmitError, HostSubscription};
use crate::state::AppState;
use serde::Serialize;
use tokio::sync::broadcast;

/// `AppState`；宿主上下文未注册或 `AppState` 尚未就绪时 panic（与 tauri `Manager::state` 同契约）。
pub fn app_state() -> &'static AppState {
    match context() {
        Ok(context) => context.state(),
        Err(error) => panic!("{error}"),
    }
}

/// `AppState`；宿主上下文未注册或 `AppState` 尚未就绪时返回 `None`。
pub fn try_app_state() -> Option<&'static AppState> {
    context().ok().and_then(|context| context.try_state())
}

/// 发给所有窗口与宿主内订阅方；宿主上下文未注册时返回 [`HostEmitError::Emit`]。
pub fn emit<T: Serialize + Clone>(event: &str, payload: T) -> Result<(), HostEmitError> {
    context().map_err(HostEmitError::Emit)?.emit(event, payload)
}

/// 订阅一个事件。宿主上下文未注册时记 warn，返回一个已关闭的订阅（第一次 `recv` 就是 `Closed`）。
pub fn subscribe(event: &str) -> HostSubscription {
    match context() {
        Ok(context) => context.events().subscribe(event),
        Err(error) => {
            tracing::warn!(target: HOST_LOG_TARGET, event, %error, "host subscription closed");
            closed_subscription()
        }
    }
}

fn closed_subscription() -> HostSubscription {
    let (sender, receiver) = broadcast::channel(HOST_SUBSCRIPTION_CAPACITY);
    drop(sender);
    HostSubscription::new(receiver, Box::new(|| {}))
}

#[cfg(test)]
#[path = "access_tests.rs"]
mod tests;
