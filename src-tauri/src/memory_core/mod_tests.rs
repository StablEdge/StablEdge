use std::sync::Arc;

use serde_json::json;

use super::admin::applied;
use super::thread::thread_applied;
use super::*;
use crate::host::test_support::{install_loopback, LoopbackEvents};
use crate::recall::memory::MutationResult;
use crate::recall::thread_memory::{self, ThreadMemoryChange, ThreadMemoryEntry};
use crate::tui_bridge::protocol_settings_write::events::SETTINGS_CHANGED;

fn thread_entry() -> ThreadMemoryEntry {
    ThreadMemoryEntry {
        id: "tm-0123456789ab".into(),
        scope: thread_memory::THREAD_MEMORY_SCOPE,
        text: "禁止 stash".into(),
        revision: 2,
        created_at: 1,
        updated_at: 2,
    }
}

#[test]
fn memory_codes_become_error_codes() {
    let error = write_error("MEMORY_DEEP_TOO_LONG: deep memory must be short".into());
    assert_eq!(error.code, "MEMORY_DEEP_TOO_LONG");
    assert!(error.message.contains("must be short"));
    assert_eq!(
        write_error("database is locked: retry".into()).code,
        "VALIDATION_FAILED"
    );
}

#[test]
fn long_term_changes_map_to_their_codes() {
    let applied_value = applied(MutationResult::Applied {
        value: 7,
        revision: 3,
    })
    .unwrap();
    assert_eq!(applied_value, (7, 3));
    let missing = applied::<i32>(MutationResult::NotFound).unwrap_err();
    assert_eq!(missing.code, MEMORY_NOT_FOUND);
    let conflict = applied::<i32>(MutationResult::Conflict { actual_revision: 4 }).unwrap_err();
    assert_eq!(conflict.code, MEMORY_REVISION_CONFLICT);
    assert!(conflict.message.contains("revision 4"));
}

#[test]
fn thread_changes_map_to_the_long_term_panel_codes() {
    assert_eq!(
        thread_applied("t", ThreadMemoryChange::Applied(thread_entry())).unwrap(),
        thread_entry()
    );
    let missing = thread_applied("t", ThreadMemoryChange::NotFound).unwrap_err();
    assert_eq!(missing.code, MEMORY_NOT_FOUND);
    let conflict =
        thread_applied("t", ThreadMemoryChange::Conflict { actual_revision: 3 }).unwrap_err();
    assert_eq!(conflict.code, MEMORY_REVISION_CONFLICT);
    assert!(conflict.message.contains("revision 3"));
}

#[test]
fn budget_errors_keep_their_code() {
    let error = write_error(format!(
        "{}: entries 31/30, chars 10/2000",
        thread_memory::THREAD_MEMORY_BUDGET_EXCEEDED
    ));
    assert_eq!(error.code, thread_memory::THREAD_MEMORY_BUDGET_EXCEEDED);
}

#[test]
fn settings_changed_carries_section_fields_and_initiator_only() {
    let events = Arc::new(LoopbackEvents::default());
    let _guard = install_loopback(events.clone());
    let ctx = crate::host::context().unwrap();
    notify_settings_changed(
        ctx,
        sections::MEMORY,
        fields::MEMORY,
        SettingsInitiator::Terminal,
    );
    let sent = events.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].1, SETTINGS_CHANGED);
    assert_eq!(
        sent[0].2,
        json!({ "section": "memory", "fields": ["entries"], "initiator": "terminal" })
    );
}

#[test]
fn state_not_ready_is_an_error_not_a_panic() {
    let events = Arc::new(LoopbackEvents::default());
    let _guard = install_loopback(events);
    let ctx = crate::host::context().unwrap();
    let error = ready_state(ctx, MEMORY_STORAGE_UNAVAILABLE)
        .err()
        .expect("not-ready state is reported");
    assert_eq!(error.code, MEMORY_STORAGE_UNAVAILABLE);
}
