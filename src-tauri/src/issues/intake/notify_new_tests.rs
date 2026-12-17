use serde_json::json;

use super::*;
use crate::host::attention::AttentionKind;
use crate::host::attention_inbox::{PARAM_COUNT, PARAM_INTAKE_ID, PARAM_SOURCE, PARAM_TITLE};

const ROOT: &str = "/users/a";

fn pending(id: &str, source: &str, created_at: i64, quiet: bool) -> IntakeItem {
    serde_json::from_value(json!({
        "id": id, "source": source, "link": "", "externalThreadId": id, "actor": "u1",
        "actorDisplay": null, "actorIsBot": false, "directed": true, "strength": "explicit",
        "title": format!("标题{id}"), "text": "", "note": null, "type": null, "state": "pending",
        "judgeState": "done", "judgeErrorCode": null, "suggestion": "accept",
        "suggestedTitle": null, "suggestedScope": null, "evidence": [], "rules": [],
        "wouldAccept": false, "capTier": "commit", "issueId": null, "decidedBy": null,
        "decisionReason": null, "decidedAt": null, "replyState": null, "replyAttempts": 0,
        "replyEffectId": null, "createdAt": created_at, "updatedAt": created_at, "agent": null,
        "handoffAllowed": false, "notifyQuiet": quiet
    }))
    .unwrap()
}

#[test]
fn first_read_and_account_switch_only_remember() {
    let mut seen = None;
    let items = [pending("a", "agent", 1, false)];
    assert!(fresh(&mut seen, Path::new(ROOT), &items).is_empty());
    let more = [
        pending("a", "agent", 1, false),
        pending("b", "agent", 2, false),
    ];
    assert!(fresh(&mut seen, Path::new("/users/b"), &more).is_empty());
    let got = fresh(&mut seen, Path::new("/users/b"), &more);
    assert!(got.is_empty(), "同账号再读，没有新的");
}

#[test]
fn new_items_are_reported_once_and_quiet_ones_skipped() {
    let mut seen = None;
    fresh(
        &mut seen,
        Path::new(ROOT),
        &[pending("a", "agent", 1, false)],
    );
    let next = [
        pending("a", "agent", 1, false),
        pending("b", "agent", 2, false),
        pending("c", "github", 3, true),
    ];
    let got: Vec<&str> = fresh(&mut seen, Path::new(ROOT), &next)
        .iter()
        .map(|item| item.id.as_str())
        .collect();
    assert_eq!(got, ["b"]);
    assert!(fresh(&mut seen, Path::new(ROOT), &next).is_empty());
}

#[test]
fn batch_becomes_one_event_with_the_latest_item() {
    let items = [
        pending("a", "agent", 5, false),
        pending("b", "github", 9, false),
    ];
    let refs: Vec<&IntakeItem> = items.iter().collect();
    let event = event_for(&refs).unwrap();
    assert_eq!(event.kind, AttentionKind::TodoNew);
    assert_eq!(event.body_params[PARAM_COUNT], "2");
    assert_eq!(event.body_params[PARAM_INTAKE_ID], "b");
    assert_eq!(event.body_params[PARAM_SOURCE], "", "来源不一");
    assert_eq!(event.body_params[PARAM_TITLE], "标题b");

    let one = [pending("a", "agent", 5, false)];
    let refs: Vec<&IntakeItem> = one.iter().collect();
    assert_eq!(event_for(&refs).unwrap().body_params[PARAM_SOURCE], "agent");
    assert!(event_for(&[]).is_none());
}
