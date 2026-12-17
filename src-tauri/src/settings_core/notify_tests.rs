//! `settings_changed`：载荷只有 section、字段名和发起方；图形版窗口收到恰好一条。

use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::host::events::EmitTarget;
use crate::host::test_support::{LoopbackEvents, NoPaths, NotReady};
use crate::tui_bridge::protocol_settings_write::events::SETTINGS_CHANGED as BRIDGE_SETTINGS_CHANGED;
use crate::tui_bridge::protocol_settings_write::sections;

fn loopback_ctx(events: Arc<LoopbackEvents>) -> HostContext {
    HostContext::new(events, Arc::new(NoPaths), Arc::new(NotReady))
}

#[test]
fn payload_carries_names_but_no_values() {
    assert_eq!(
        payload(
            sections::SAFETY,
            &["access_scope", "agent_reads_user_terminal_logs"],
            SettingsInitiator::Terminal,
        ),
        json!({
            "section": "safety",
            "fields": ["access_scope", "agent_reads_user_terminal_logs"],
            "initiator": "terminal",
        })
    );
}

#[test]
fn changed_emits_once_to_all_windows() {
    let events = Arc::new(LoopbackEvents::default());
    let ctx = loopback_ctx(events.clone());
    changed(
        &ctx,
        sections::PROMPT_SUPPLEMENT,
        &["prompt_overrides"],
        SettingsInitiator::Desktop,
    );
    assert_eq!(
        events.sent(),
        vec![(
            EmitTarget::All,
            GUI_SETTINGS_CHANGED.to_owned(),
            json!({
                "section": "prompt_supplement",
                "fields": ["prompt_overrides"],
                "initiator": "desktop",
            }),
        )]
    );
}

#[test]
fn changed_also_reaches_terminal_subscribers() {
    let events = Arc::new(LoopbackEvents::default());
    let ctx = loopback_ctx(events);
    let mut rx = crate::tui_bridge::settings_write::subscribe_broadcast_for_test();
    changed(
        &ctx,
        sections::STORAGE,
        &["output_retention_days"],
        SettingsInitiator::Terminal,
    );
    // 广播是进程级的，别的测试也可能在发：找到自己这条就行。
    let mut found = false;
    while let Ok(line) = rx.try_recv() {
        let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
        if parsed["event"] == BRIDGE_SETTINGS_CHANGED && parsed["data"]["section"] == "storage" {
            assert_eq!(parsed["data"]["fields"], json!(["output_retention_days"]));
            assert_eq!(parsed["data"]["initiator"], "terminal");
            found = true;
        }
    }
    assert!(found);
}

#[test]
fn gui_and_bridge_event_names_match() {
    assert_eq!(GUI_SETTINGS_CHANGED, BRIDGE_SETTINGS_CHANGED);
    assert!(crate::ipc::constants::settings_events::ALL
        .iter()
        .any(|(name, value)| *name == "SETTINGS_CHANGED" && *value == GUI_SETTINGS_CHANGED));
}

#[test]
fn initiator_wire_values() {
    assert_eq!(SettingsInitiator::Desktop.as_str(), "desktop");
    assert_eq!(SettingsInitiator::Terminal.as_str(), "terminal");
}
