use std::time::{Duration, Instant};

use serde_json::json;

use super::*;

const CURRENT: &str = "thread-current";
const OTHER: &str = "thread-other";

fn change(thread_id: &str, kinds_list: &[&str]) -> Change {
    Change::parse(&json!({ "thread_id": thread_id, "kinds": kinds_list }))
}

fn idle() -> Context<'static> {
    Context {
        current: Some(CURRENT),
        ..Context::default()
    }
}

#[test]
fn parse_reads_id_and_kinds_and_tolerates_missing_fields() {
    let parsed = change(CURRENT, &[kinds::MESSAGES, kinds::MODEL]);
    assert_eq!(parsed.thread_id.as_deref(), Some(CURRENT));
    assert!(parsed.has(kinds::MESSAGES) && parsed.has(kinds::MODEL));
    let bare = Change::parse(&json!({}));
    assert_eq!(bare, Change::default());
}

#[test]
fn other_threads_only_refresh_the_list_when_entries_change() {
    let plan = decide(&change(OTHER, &[kinds::CREATED, kinds::MESSAGES]), &idle());
    assert_eq!(
        plan,
        Plan {
            reload_list: true,
            ..Plan::default()
        }
    );
    for kind in [kinds::TITLE, kinds::DELETED] {
        assert!(decide(&change(OTHER, &[kind]), &idle()).reload_list);
    }
    // 别的对话只是消息 / 模型 / 轮次变了：不动列表编号，也不动当前对话。
    let quiet = decide(
        &change(OTHER, &[kinds::MESSAGES, kinds::MODEL, kinds::TURN_STARTED]),
        &idle(),
    );
    assert_eq!(quiet, Plan::default());
    // 没打开对话时也不重拉模型。
    let none = Context::default();
    assert!(!decide(&change(OTHER, &[kinds::MODEL]), &none).reload_model);
}

#[test]
fn current_thread_reloads_messages_and_model_when_idle() {
    let plan = decide(&change(CURRENT, &[kinds::MESSAGES, kinds::MODEL]), &idle());
    assert!(plan.reload_messages && plan.reload_model && !plan.reload_list);
    let renamed = decide(&change(CURRENT, &[kinds::TITLE]), &idle());
    assert!(renamed.reload_list && !renamed.reload_messages);
    assert!(!plan.defer_messages && !plan.defer_model);
}

#[test]
fn own_turn_defers_model_and_ignores_its_own_echo() {
    let ctx = Context {
        own_turn: true,
        ..idle()
    };
    let plan = decide(
        &change(
            CURRENT,
            &[kinds::TURN_STARTED, kinds::MESSAGES, kinds::MODEL],
        ),
        &ctx,
    );
    assert!(plan.defer_model && !plan.reload_model);
    assert!(!plan.reload_messages && !plan.defer_messages);
    assert_eq!(plan.busy_elsewhere, None);
}

#[test]
fn echo_grace_after_own_turn_skips_message_reload() {
    let ctx = Context {
        echo_grace: true,
        ..idle()
    };
    let plan = decide(
        &change(CURRENT, &[kinds::TURN_ENDED, kinds::MESSAGES]),
        &ctx,
    );
    assert!(!plan.reload_messages && plan.busy_elsewhere.is_none());
}

#[test]
fn external_turn_refreshes_at_start_and_end_and_defers_in_between() {
    let start = decide(&change(CURRENT, &[kinds::TURN_STARTED]), &idle());
    assert!(start.reload_messages);
    assert_eq!(start.busy_elsewhere, Some(true));

    let busy = Context {
        busy_elsewhere: true,
        ..idle()
    };
    let middle = decide(&change(CURRENT, &[kinds::MESSAGES]), &busy);
    assert!(middle.defer_messages && !middle.reload_messages);

    let end = decide(
        &change(CURRENT, &[kinds::TURN_ENDED, kinds::MESSAGES]),
        &busy,
    );
    assert!(end.reload_messages);
    assert_eq!(end.busy_elsewhere, Some(false));
}

#[test]
fn deleting_the_current_thread_wins_over_other_kinds() {
    let plan = decide(
        &change(CURRENT, &[kinds::MESSAGES, kinds::DELETED]),
        &idle(),
    );
    assert!(plan.deleted && !plan.reload_messages);
}

#[test]
fn echo_grace_expires() {
    let mut state = SyncState::default();
    let now = Instant::now();
    assert!(!state.in_echo_grace(now));
    state.mark_own_change(now);
    assert!(state.in_echo_grace(now + Duration::from_millis(500)));
    assert!(!state.in_echo_grace(now + OWN_TURN_ECHO_GRACE));
}

#[test]
fn switching_threads_clears_busy_and_dirty_flags() {
    let mut state = SyncState {
        busy_elsewhere: true,
        dirty_messages: true,
        dirty_model: true,
        ..SyncState::default()
    };
    state.reset_thread();
    assert!(!state.busy_elsewhere && !state.dirty_messages && !state.dirty_model);
}
