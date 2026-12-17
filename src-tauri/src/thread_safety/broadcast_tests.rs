//! [`broadcast`] 经宿主事件口发 `thread_safety_changed`（方案 C 1c）：事件名与载荷不变。
use std::sync::Arc;

use super::*;
use crate::host::events::EmitTarget;
use crate::host::test_support::{install_loopback, LoopbackEvents};
use crate::ipc::constants::thread_events::THREAD_SAFETY_CHANGED;

#[test]
fn broadcast_emits_changed_event_through_host() {
    let events = Arc::new(LoopbackEvents::default());
    let _host = install_loopback(events.clone());
    let payload = ThreadSafetyChangedPayload {
        revision: 42,
        initiator: Initiator::Desktop,
        reason: Reason::Set,
        global_level: Level::Confirm,
        conversation_id: Some("conv_1".into()),
        level: Some(Level::AutoAllow),
        source: None,
        expires_at: Some(1_234),
        device_id: None,
        device_name: None,
    };

    broadcast(&payload);

    let expected = serde_json::json!({
        "revision": 42,
        "initiator": "desktop",
        "reason": "set",
        "global_level": "confirm",
        "conversation_id": "conv_1",
        "level": "auto_allow",
        "source": null,
        "expires_at": 1_234,
        "device_id": null,
        "device_name": null,
    });
    assert_eq!(
        events.sent(),
        vec![(EmitTarget::All, THREAD_SAFETY_CHANGED.to_owned(), expected)]
    );
}
