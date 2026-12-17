//! 系统通知 → 终端：宿主事件 [`HOST_NOTIFY`]（纯终端宿主的 `crate::notify` 出口发）按 `op`
//! 转成桥事件 `notify` / `notify_retract`，广播给已认证连接。
//!
//! 负载原样转发，只去掉 `op`；字段含义见 `protocol_notify.rs`。系统通知已经弹出来时
//! `os_delivered` 为真，客户端只在为假时自己响铃 / 显示横幅。落后丢了事件不补：提醒是一次性的，
//! 补发旧提醒反而误导。

use serde_json::Value;

use super::protocol::notify::events;
use super::{broadcast, host_feed};
use crate::notify::{HOST_NOTIFY, OP_FIELD, OP_RETRACT, OP_SHOW};

/// 取出 `op` 并换成桥事件名；不认识的 `op` 返回 `None`（不转发）。
fn bridge_event(payload: &mut Value) -> Option<&'static str> {
    let op = payload.as_object_mut()?.remove(OP_FIELD)?;
    match op.as_str()? {
        OP_SHOW => Some(events::NOTIFY),
        OP_RETRACT => Some(events::NOTIFY_RETRACT),
        _ => None,
    }
}

fn forward_one(mut payload: Value) {
    if let Some(event) = bridge_event(&mut payload) {
        broadcast::publish(event, payload);
    }
}

/// 起桥时挂一次。
pub(super) fn spawn_forwarder() {
    host_feed::forward(HOST_NOTIFY, forward_one, |_| {});
}

#[cfg(test)]
#[path = "notify_tests.rs"]
mod tests;
