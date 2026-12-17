//! 宿主能力下发到终端（方案 C 能力线）：`hello.host` 追加静态能力串与 `runtime_caps` 快照，
//! 能力变了广播 [`events::HOST_CAPABILITIES_CHANGED`]。
//!
//! 能力（有没有屏幕、能不能弹通知……）会在宿主跑着时变：远程桌面断开、显示服务器退出、
//! 显示器拔掉。起桥后每 [`POLL`] 探一次（`host::capabilities::current_async`），和上次不同才推，
//! `data` 同 `hello.host.runtime_caps`。没有终端连着时不探：刚连上的窗口从 `hello` 拿当时的快照，
//! 之后的轮询拿它和上次记下的比，最多多推一次相同的值。
//!
//! 字段名、事件名与静态能力串在 `protocol_caps.rs`；客户端有同名常量。

use std::sync::OnceLock;
use std::time::Duration;

use serde_json::Value;
use tokio::sync::Mutex;
use tokio::time::MissedTickBehavior;

use super::protocol::caps::{capabilities, events, fields};
use super::{broadcast, LOG_TARGET};
use crate::host::capabilities::{current_async, HostCapabilities};

/// 多久探一次宿主能力。
pub(super) const POLL: Duration = Duration::from_secs(5);

/// 往 `hello.host` 里追加静态能力串（已有的不重复加）并放进 `runtime_caps` 快照。
/// `host` 不是对象时原样返回（`host_caps::hello_host` 总是对象，这里不替它造形状）。
pub(super) fn extend_host(mut host: Value, runtime: HostCapabilities) -> Value {
    let Some(object) = host.as_object_mut() else {
        return host;
    };
    let list = object
        .entry(fields::CAPABILITIES)
        .or_insert_with(|| Value::Array(Vec::new()));
    if let Some(list) = list.as_array_mut() {
        for capability in capabilities::STATIC {
            if !list.iter().any(|item| item.as_str() == Some(capability)) {
                list.push(Value::from(capability));
            }
        }
    }
    object.insert(fields::RUNTIME_CAPS.to_owned(), snapshot(runtime));
    host
}

/// 能力快照的线上形状（每次都带全部字段）。
pub(super) fn snapshot(runtime: HostCapabilities) -> Value {
    serde_json::to_value(runtime).unwrap_or(Value::Null)
}

/// `hello` 用：现探一次能力，追加到 `host` 上。
pub(super) async fn hello_host(host: Value) -> Value {
    extend_host(host, current_async().await)
}

/// 要不要推：第一次看（还没有上一次）只记下，不推；之后变了才推。
pub(super) fn should_publish(previous: Option<&HostCapabilities>, next: &HostCapabilities) -> bool {
    previous.is_some_and(|previous| previous != next)
}

/// 记下这次探到的能力，返回要不要推。
pub(super) fn record(last: &mut Option<HostCapabilities>, next: HostCapabilities) -> bool {
    let publish = should_publish(last.as_ref(), &next);
    *last = Some(next);
    publish
}

/// 上次探到的能力；`None` 是还没探过。
fn last_seen() -> &'static Mutex<Option<HostCapabilities>> {
    static LAST: OnceLock<Mutex<Option<HostCapabilities>>> = OnceLock::new();
    LAST.get_or_init(|| Mutex::new(None))
}

/// 有终端在听就探一次，变了就推；返回收到的连接数，没推为 0。
pub(super) async fn check() -> usize {
    if !broadcast::has_subscribers() {
        return 0;
    }
    let mut last = last_seen().lock().await;
    let next = current_async().await;
    if !record(&mut last, next) {
        return 0;
    }
    let reached = broadcast::publish(events::HOST_CAPABILITIES_CHANGED, snapshot(next));
    tracing::info!(target: LOG_TARGET, reached, ?next, "tui host capabilities changed");
    reached
}

/// 起桥时调一次。
pub(super) fn spawn() {
    crate::runtime::spawn_background(async move {
        let mut tick = tokio::time::interval(POLL);
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            tick.tick().await;
            check().await;
        }
    });
}

#[cfg(test)]
#[path = "runtime_caps_tests.rs"]
mod tests;
