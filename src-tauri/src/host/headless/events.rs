//! 纯终端宿主的事件实现：没有 webview，一切都走进程内总线（[`BridgeBus`]）。
//!
//! | `EmitTarget` | 去向 |
//! |---|---|
//! | `All` | 总线（宿主内订阅方：桥、手机转发等） |
//! | `Bridge` | 总线 |
//! | `Window(label)` | 丢弃（没有窗口；trace 一行） |
//!
//! 订阅只收 `All` 与 `Bridge`，与 GUI 实现的契约一致（见 `host::events::HostEvents::subscribe`）。

use super::super::bus::BridgeBus;
use super::super::constants::{HOST_LOG_TARGET, HOST_SUBSCRIPTION_CAPACITY};
use super::super::events::{EmitTarget, HostEmitError, HostEvents, HostSubscription};
use serde_json::Value;
use std::any::Any;
use tokio::sync::broadcast;

/// 纯终端宿主事件实现。
#[derive(Default)]
pub struct HeadlessEvents {
    bus: BridgeBus,
}

impl HostEvents for HeadlessEvents {
    fn emit(&self, target: EmitTarget, event: &str, payload: Value) -> Result<(), HostEmitError> {
        match target {
            EmitTarget::All | EmitTarget::Bridge => {
                if self.bus.publish(event, &payload) == 0 {
                    tracing::trace!(target: HOST_LOG_TARGET, event, "host event has no subscriber");
                }
            }
            EmitTarget::Window(label) => {
                tracing::trace!(target: HOST_LOG_TARGET, event, label, "drop window event: no windows in the terminal host");
            }
        }
        Ok(())
    }

    fn subscribe(&self, event: &str) -> HostSubscription {
        let (sender, receiver) = broadcast::channel(HOST_SUBSCRIPTION_CAPACITY);
        let id = self.bus.attach(event, sender);
        let bus = self.bus.clone();
        let detached = event.to_owned();
        HostSubscription::new(receiver, Box::new(move || bus.detach(&detached, id)))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn all_and_bridge_reach_subscribers_window_is_dropped() {
        let events = HeadlessEvents::default();
        let mut subscription = events.subscribe("e");
        events.emit(EmitTarget::All, "e", json!(1)).unwrap();
        events.emit(EmitTarget::Bridge, "e", json!(2)).unwrap();
        events
            .emit(EmitTarget::Window("main".into()), "e", json!(3))
            .unwrap();
        assert_eq!(subscription.try_recv().unwrap(), Some(json!(1)));
        assert_eq!(subscription.try_recv().unwrap(), Some(json!(2)));
        assert_eq!(subscription.try_recv().unwrap(), None);
    }

    #[test]
    fn dropping_the_subscription_detaches_it() {
        let events = HeadlessEvents::default();
        let subscription = events.subscribe("e");
        assert_eq!(events.bus.subscriber_count("e"), 1);
        drop(subscription);
        assert_eq!(events.bus.subscriber_count("e"), 0);
        events.emit(EmitTarget::All, "e", json!(1)).unwrap();
    }
}
