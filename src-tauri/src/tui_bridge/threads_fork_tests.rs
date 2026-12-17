use serde_json::{json, Value};

use super::*;
use crate::tui_bridge::protocol::reply_line;
use crate::tui_bridge::text::render;

fn thread(workspace: Option<&str>) -> ThreadInfo {
    serde_json::from_value(json!({
        "id": "thread-a", "title": "周报", "created_at": 1, "updated_at": 2, "is_pinned": false,
        "msg_count": 7, "token_count": 0, "summary": null, "workspace_uuid": workspace,
        "cache_epoch": 1, "history_trim_fingerprint": "", "structure_fingerprint": "",
        "scope_fingerprint": "", "model_config_fingerprint": "", "cache_boundary_pending": null,
        "usage_segment_id": null, "mode_signature": null, "forked_from": null, "archived_at": null,
    }))
    .expect("thread info")
}

fn error_line(error: BridgeError) -> Value {
    serde_json::from_str(&reply_line(1, &Err(error))).expect("reply json")
}

#[test]
fn fork_without_confirm_carries_summary_and_worktree_option() {
    let line = error_line(confirm_required(&thread(Some("ws-1")), false));
    let error = &line["error"];
    assert_eq!(error["code"], "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED");
    assert_eq!(error["message_key"], text_keys::FORK_CONFIRM);
    assert_eq!(error["params"]["title"], "周报");
    assert_eq!(error["thread"]["id"], "thread-a");
    assert_eq!(error["thread"]["busy"], false);
    assert_eq!(error[FIELD_FORK]["worktree_available"], true);
    let line = error_line(confirm_required(&thread(None), true));
    assert_eq!(line["error"][FIELD_FORK]["worktree_available"], false);
}

#[test]
fn refusals_carry_reason_and_a_rendered_key() {
    let all = [
        ForkRefusal::Channel,
        ForkRefusal::Task,
        ForkRefusal::Streaming,
        ForkRefusal::ActivePlan,
        ForkRefusal::NoAnchor,
        ForkRefusal::WorktreeNeedsProject,
        ForkRefusal::ScopeInheritFailed,
    ];
    for refusal in all {
        let line = error_line(refused(refusal));
        assert_eq!(line["error"]["code"], "TUI_BRIDGE_FORK_REFUSED");
        assert_eq!(line["error"][FIELD_REASON], refusal.name());
        assert_eq!(line["error"]["message_key"], refusal_key(refusal));
        assert_ne!(render(refusal_key(refusal), &[]), refusal_key(refusal));
    }
    assert_ne!(
        render(text_keys::FORK_CONFIRM, &[("title", "x")]),
        text_keys::FORK_CONFIRM
    );
}
