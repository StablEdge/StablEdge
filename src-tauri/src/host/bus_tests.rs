//! 进程内事件总线。

use super::bus::BridgeBus;
use serde_json::{json, Value};
use tokio::sync::broadcast;

const EVENT: &str = "host_bus_test";
const OTHER_EVENT: &str = "host_bus_other";
const CAPACITY: usize = 4;

fn channel() -> (broadcast::Sender<Value>, broadcast::Receiver<Value>) {
    broadcast::channel(CAPACITY)
}

#[test]
fn publish_reaches_subscribers_of_the_same_event_only() {
    let bus = BridgeBus::default();
    let (tx, mut rx) = channel();
    let (other_tx, mut other_rx) = channel();
    bus.attach(EVENT, tx);
    bus.attach(OTHER_EVENT, other_tx);
    let payload = json!({ "n": 1 });

    assert_eq!(bus.publish(EVENT, &payload), 1);
    assert_eq!(rx.try_recv().expect("delivered"), payload);
    assert!(other_rx.try_recv().is_err());
}

#[test]
fn detach_stops_delivery_and_clears_the_event_entry() {
    let bus = BridgeBus::default();
    let (tx, mut rx) = channel();
    let id = bus.attach(EVENT, tx);
    bus.detach(EVENT, id);

    assert_eq!(bus.subscriber_count(EVENT), 0);
    assert_eq!(bus.publish(EVENT, &Value::Null), 0);
    assert!(rx.try_recv().is_err());
}

#[test]
fn detach_only_removes_the_matching_subscriber() {
    let bus = BridgeBus::default();
    let (first_tx, _first_rx) = channel();
    let (second_tx, mut second_rx) = channel();
    let first = bus.attach(EVENT, first_tx);
    let other = bus.attach(OTHER_EVENT, channel().0);
    bus.attach(EVENT, second_tx);
    bus.detach(EVENT, first);
    // 别的事件名下的 id 不影响本事件的登记。
    bus.detach(EVENT, other);

    assert_eq!(bus.subscriber_count(EVENT), 1);
    assert_eq!(bus.publish(EVENT, &Value::Null), 1);
    assert_eq!(second_rx.try_recv().expect("delivered"), Value::Null);
}

#[test]
fn publish_does_not_count_dropped_receivers() {
    let bus = BridgeBus::default();
    let (tx, rx) = channel();
    drop(rx);
    bus.attach(EVENT, tx);

    assert_eq!(bus.publish(EVENT, &Value::Null), 0);
}
