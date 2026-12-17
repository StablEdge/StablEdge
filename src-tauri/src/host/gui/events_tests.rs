//! GUI 事件实现：目标映射、Bridge 不进 tauri、订阅与退订。

use super::events::{tauri_target, GuiHostEvents, RawHandler, TauriSide};
use crate::host::events::{EmitTarget, HostEmitError, HostEvents};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::EventTarget;

const EVENT: &str = "host_events_test";
const OTHER_EVENT: &str = "host_events_other";
const LABEL: &str = "main";
const THREAD_ID: &str = "thread-1";
const TAURI_FAILURE: &str = "tauri emit failed";
const NOT_JSON: &str = "not json";

type Sent = Vec<(EventTarget, String, Value)>;

#[derive(Default)]
struct FakeInner {
    sent: Mutex<Sent>,
    listeners: Mutex<HashMap<u32, (String, RawHandler)>>,
    next_id: Mutex<u32>,
    fail_with: Mutex<Option<String>>,
}

/// 模拟 tauri：记录每次发送；App 目标的监听者收得到 `Any`，收不到 `AnyLabel`
/// （与 tauri 2.10 `match_any_or_filter` 一致）。
#[derive(Clone, Default)]
struct FakeSide {
    inner: Arc<FakeInner>,
}

impl FakeSide {
    fn sent(&self) -> Sent {
        self.inner.sent.lock().expect("sent lock").clone()
    }

    fn listener_count(&self) -> usize {
        self.inner.listeners.lock().expect("listeners lock").len()
    }

    fn deliver_raw(&self, event: &str, raw: &str) {
        let listeners = self.inner.listeners.lock().expect("listeners lock");
        for (name, handler) in listeners.values() {
            if name == event {
                handler(raw);
            }
        }
    }
}

impl TauriSide for FakeSide {
    fn send_to<S: Serialize + Clone>(
        &self,
        target: EventTarget,
        event: &str,
        payload: S,
    ) -> Result<(), String> {
        if let Some(message) = self.inner.fail_with.lock().expect("fail lock").clone() {
            return Err(message);
        }
        let value = serde_json::to_value(&payload).map_err(|error| error.to_string())?;
        if target == EventTarget::Any {
            self.deliver_raw(event, &value.to_string());
        }
        self.inner
            .sent
            .lock()
            .expect("sent lock")
            .push((target, event.to_owned(), value));
        Ok(())
    }

    fn listen_app(&self, event: &str, handler: RawHandler) -> u32 {
        let mut next = self.inner.next_id.lock().expect("id lock");
        *next += 1;
        self.inner
            .listeners
            .lock()
            .expect("listeners lock")
            .insert(*next, (event.to_owned(), handler));
        *next
    }

    fn drop_listener(&self, id: u32) {
        self.inner
            .listeners
            .lock()
            .expect("listeners lock")
            .remove(&id);
    }
}

#[derive(Serialize, Clone)]
struct Payload {
    thread_id: String,
}

fn payload_json() -> Value {
    json!({ "thread_id": THREAD_ID })
}

#[test]
fn tauri_target_mapping_is_fixed() {
    assert_eq!(tauri_target(&EmitTarget::All), Some(EventTarget::Any));
    assert_eq!(
        tauri_target(&EmitTarget::Window(LABEL.to_owned())),
        Some(EventTarget::AnyLabel {
            label: LABEL.to_owned()
        })
    );
    assert_eq!(tauri_target(&EmitTarget::Bridge), None);
}

#[test]
fn bridge_reaches_subscriber_and_never_touches_tauri() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side.clone());
    let mut subscription = events.subscribe(EVENT);

    events
        .emit(EmitTarget::Bridge, EVENT, payload_json())
        .expect("bridge emit");

    assert_eq!(subscription.try_recv(), Ok(Some(payload_json())));
    assert_eq!(subscription.try_recv(), Ok(None));
    assert!(side.sent().is_empty());
}

#[test]
fn all_goes_to_tauri_any_and_reaches_subscriber_once() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side.clone());
    let mut subscription = events.subscribe(EVENT);

    events
        .emit(EmitTarget::All, EVENT, payload_json())
        .expect("emit all");

    assert_eq!(
        side.sent(),
        vec![(EventTarget::Any, EVENT.to_owned(), payload_json())]
    );
    assert_eq!(subscription.try_recv(), Ok(Some(payload_json())));
    assert_eq!(subscription.try_recv(), Ok(None));
}

#[test]
fn window_goes_to_tauri_label_and_skips_subscriber() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side.clone());
    let mut subscription = events.subscribe(EVENT);

    events
        .emit(EmitTarget::Window(LABEL.to_owned()), EVENT, payload_json())
        .expect("emit window");

    assert_eq!(
        side.sent(),
        vec![(
            EventTarget::labeled(LABEL),
            EVENT.to_owned(),
            payload_json()
        )]
    );
    assert_eq!(subscription.try_recv(), Ok(None));
}

#[test]
fn emit_serialize_passes_the_typed_payload_through() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side.clone());

    events
        .emit_serialize(
            EmitTarget::All,
            EVENT,
            Payload {
                thread_id: THREAD_ID.to_owned(),
            },
        )
        .expect("emit typed");

    assert_eq!(
        side.sent(),
        vec![(EventTarget::Any, EVENT.to_owned(), payload_json())]
    );
}

#[test]
fn tauri_failure_text_is_kept_verbatim() {
    let side = FakeSide::default();
    *side.inner.fail_with.lock().expect("fail lock") = Some(TAURI_FAILURE.to_owned());
    let events = GuiHostEvents::new(side);

    let error = events
        .emit(EmitTarget::All, EVENT, Value::Null)
        .expect_err("tauri failure");

    assert_eq!(error, HostEmitError::Emit(TAURI_FAILURE.to_owned()));
    assert_eq!(error.to_string(), TAURI_FAILURE);
}

#[test]
fn subscriber_only_sees_its_own_event_name() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side);
    let mut subscription = events.subscribe(EVENT);

    events
        .emit(EmitTarget::All, OTHER_EVENT, Value::Null)
        .expect("emit other");
    events
        .emit(EmitTarget::Bridge, OTHER_EVENT, Value::Null)
        .expect("bridge other");

    assert_eq!(subscription.try_recv(), Ok(None));
}

#[test]
fn non_json_payload_is_dropped() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side.clone());
    let mut subscription = events.subscribe(EVENT);

    side.deliver_raw(EVENT, NOT_JSON);

    assert_eq!(subscription.try_recv(), Ok(None));
}

#[test]
fn dropping_the_subscription_unlistens() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side.clone());
    let subscription = events.subscribe(EVENT);
    assert_eq!(side.listener_count(), 1);

    drop(subscription);

    assert_eq!(side.listener_count(), 0);
}

#[tokio::test]
async fn recv_waits_for_a_bridge_event() {
    let side = FakeSide::default();
    let events = GuiHostEvents::new(side);
    let mut subscription = events.subscribe(EVENT);

    events
        .emit(EmitTarget::Bridge, EVENT, payload_json())
        .expect("bridge emit");

    assert_eq!(subscription.recv().await, Ok(payload_json()));
}
