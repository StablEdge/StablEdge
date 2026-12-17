//! 登记点（me-strip [registry]）：终端桥的消息中心（`notifications.*`、内容合规 `notifications.context` /
//! `notifications.act` / `auth.content_audit.ack`）。本体在 `notifications.rs` / `notifications_audit.rs`，
//! 依赖团队版统一同步 `sync/`；StablEdge Me 不编译，这几个方法按未知方法回。
//!
//! 本机提醒推给终端（`notify` / `notify_retract`）走 `crate::notify`，不在这里。

use serde_json::Value;

#[cfg(not(feature = "me"))]
use super::protocol::notify::methods;
use super::protocol::BridgeResult;
// 本体里的 `super::` 指向这里，转一层桥内的兄弟模块。
#[cfg(not(feature = "me"))]
use super::{broadcast, host_feed, mobile, mode, protocol, text};

#[cfg(not(feature = "me"))]
#[path = "notifications.rs"]
mod notifications;

/// 这个方法归不归消息中心。
pub(super) fn handles(method: &str) -> bool {
    #[cfg(not(feature = "me"))]
    {
        matches!(
            method,
            methods::NOTIFICATIONS_LIST
                | methods::NOTIFICATIONS_MARK
                | methods::NOTIFICATIONS_READ_ALL
        ) || notifications::audit::handles(method)
    }
    #[cfg(feature = "me")]
    {
        let _ = method;
        false
    }
}

/// 分发；只在 [`handles`] 为真时调。
pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    #[cfg(not(feature = "me"))]
    {
        match method {
            methods::NOTIFICATIONS_LIST => notifications::list(),
            methods::NOTIFICATIONS_MARK => notifications::mark(params).await,
            methods::NOTIFICATIONS_READ_ALL => notifications::read_all(params).await,
            other => notifications::audit::dispatch(other, params).await,
        }
    }
    #[cfg(feature = "me")]
    {
        let _ = params;
        Err(super::protocol::BridgeError::bad_request(method.to_owned()))
    }
}

/// 起桥时挂一次：同步域更新 → `notifications_changed`。
pub(super) fn spawn_forwarder() {
    #[cfg(not(feature = "me"))]
    notifications::spawn_forwarder();
}
