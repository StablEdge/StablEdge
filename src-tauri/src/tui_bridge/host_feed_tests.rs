//! 桥经宿主订阅收事件：按 stream id 挑帧、落后时补拉、订阅关闭时退出。
//!
//! 回环上下文只对当前线程生效，所以发、收都在测试线程上（`#[tokio::test]` 默认单线程）。

use super::*;
use crate::host::test_support::{install_loopback, LoopbackEvents};
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

const STREAM: &str = "stream-a";
const OTHER_STREAM: &str = "stream-b";
const THREAD: &str = "thread-a";
const EVENT: &str = "host_feed_test";
/// 测 `Lagged` 用的小缓冲。
const SMALL_CAPACITY: usize = 2;
/// 订阅不会自己关闭时，等 `pump` 处理完已到事件的时限。
const PUMP_WAIT: std::time::Duration = std::time::Duration::from_millis(50);

fn frame(stream_id: &str, n: u64) -> Value {
    json!({ STREAM_ID_FIELD: stream_id, "n": n })
}

fn raw_subscription(capacity: usize) -> (broadcast::Sender<Value>, HostSubscription) {
    let (sender, receiver) = broadcast::channel(capacity);
    (sender, HostSubscription::new(receiver, Box::new(|| {})))
}

#[tokio::test]
async fn next_frame_picks_this_stream_from_host_emit() {
    let _guard = install_loopback(Arc::new(LoopbackEvents::default()));
    let mut frames = crate::host::subscribe(AGENT_STREAM);
    crate::host::emit(AGENT_STREAM, frame(OTHER_STREAM, 1)).expect("emit other");
    crate::host::emit(AGENT_STREAM, frame(STREAM, 2)).expect("emit own");

    assert_eq!(
        next_frame(&mut frames, STREAM, THREAD).await,
        Some(frame(STREAM, 2))
    );
}

#[tokio::test]
async fn next_frame_skips_lag_and_ends_when_closed() {
    let (sender, mut frames) = raw_subscription(SMALL_CAPACITY);
    for n in 0..3 {
        sender.send(frame(STREAM, n)).expect("send");
    }
    drop(sender);

    assert_eq!(
        next_frame(&mut frames, STREAM, THREAD).await,
        Some(frame(STREAM, 1))
    );
    assert_eq!(
        next_frame(&mut frames, STREAM, THREAD).await,
        Some(frame(STREAM, 2))
    );
    assert_eq!(next_frame(&mut frames, STREAM, THREAD).await, None);
}

#[test]
fn drain_frames_takes_only_arrived_frames_of_this_stream() {
    let _guard = install_loopback(Arc::new(LoopbackEvents::default()));
    let mut frames = crate::host::subscribe(AGENT_STREAM);
    crate::host::emit(AGENT_STREAM, frame(STREAM, 1)).expect("emit");
    crate::host::emit(AGENT_STREAM, frame(OTHER_STREAM, 2)).expect("emit");
    crate::host::emit(AGENT_STREAM, frame(STREAM, 3)).expect("emit");

    assert_eq!(
        drain_frames(&mut frames, STREAM, THREAD),
        vec![frame(STREAM, 1), frame(STREAM, 3)]
    );
    assert!(drain_frames(&mut frames, STREAM, THREAD).is_empty());
}

#[test]
fn drain_frames_survives_lag() {
    let (sender, mut frames) = raw_subscription(SMALL_CAPACITY);
    for n in 0..3 {
        sender.send(frame(STREAM, n)).expect("send");
    }

    assert_eq!(
        drain_frames(&mut frames, STREAM, THREAD),
        vec![frame(STREAM, 1), frame(STREAM, 2)]
    );
}

#[tokio::test]
async fn pump_delivers_reports_lag_and_stops_on_close() {
    let (sender, subscription) = raw_subscription(SMALL_CAPACITY);
    for n in 0..3 {
        sender.send(json!(n)).expect("send");
    }
    drop(sender);
    let received = Arc::new(Mutex::new(Vec::new()));
    let lagged = Arc::new(Mutex::new(Vec::new()));
    let (seen, skipped) = (received.clone(), lagged.clone());

    pump(
        subscription,
        EVENT,
        move |payload| seen.lock().unwrap().push(payload),
        move |count| skipped.lock().unwrap().push(count),
    )
    .await;

    assert_eq!(*received.lock().unwrap(), vec![json!(1), json!(2)]);
    assert_eq!(*lagged.lock().unwrap(), vec![1]);
}

#[tokio::test]
async fn pump_receives_host_emit_through_subscription() {
    let _guard = install_loopback(Arc::new(LoopbackEvents::default()));
    let subscription = crate::host::subscribe(EVENT);
    crate::host::emit(EVENT, json!({ "n": 1 })).expect("emit");
    let received = Arc::new(Mutex::new(Vec::new()));
    let seen = received.clone();

    // 回环总线一直持有发送端，订阅不会自己关闭：收到一条就够了，超时后结束等待。
    let pumped = pump(
        subscription,
        EVENT,
        move |payload| seen.lock().unwrap().push(payload),
        |_| {},
    );
    let _ = tokio::time::timeout(PUMP_WAIT, pumped).await;

    assert_eq!(*received.lock().unwrap(), vec![json!({ "n": 1 })]);
}
