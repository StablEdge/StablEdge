use serde_json::json;

use super::*;
use crate::channel::config::ConnectorProvider;

fn pending(id: &str, created_at: i64, suggested: Option<&str>, quiet: bool) -> IntakeItem {
    serde_json::from_value(json!({
        "id": id, "source": "agent", "link": "https://x/1", "externalThreadId": id, "actor": "u1",
        "actorDisplay": null, "actorIsBot": false, "directed": true, "strength": "explicit",
        "title": format!("标题{id}"), "text": "", "note": null, "type": null, "state": "pending",
        "judgeState": "done", "judgeErrorCode": null, "suggestion": "accept",
        "suggestedTitle": suggested, "suggestedScope": null, "evidence": [], "rules": [],
        "wouldAccept": false, "capTier": "commit", "issueId": null, "decidedBy": null,
        "decisionReason": null, "decidedAt": null, "replyState": null, "replyAttempts": 0,
        "replyEffectId": null, "createdAt": created_at, "updatedAt": created_at, "agent": null,
        "handoffAllowed": false, "notifyQuiet": quiet
    }))
    .expect("intake item")
}

#[test]
fn todos_are_newest_first_capped_and_trimmed() {
    let long = "长".repeat(TODO_TITLE_MAX_CHARS + 9);
    let mut items: Vec<IntakeItem> = (0..TODO_LIST_MAX as i64)
        .map(|n| pending(&format!("t{n}"), n, None, false))
        .collect();
    items.push(pending("newest", 10_000, Some(&long), true));
    let body = todos_body(items);
    assert_eq!(body[field::MORE], true);
    let listed = body[field::ITEMS].as_array().expect("items");
    assert_eq!(listed.len(), TODO_LIST_MAX);
    assert_eq!(listed[0]["id"], "newest");
    assert_eq!(listed[0]["quiet"], true);
    assert_eq!(listed[0]["actor_display"], "");
    assert_eq!(listed[0]["source"], "agent");
    assert_eq!(
        listed[0]["title"].as_str().expect("title").chars().count(),
        TODO_TITLE_MAX_CHARS
    );
    assert_eq!(listed[1]["title"], format!("标题t{}", TODO_LIST_MAX - 1));

    let few = todos_body(vec![pending("a", 1, Some("  "), false)]);
    assert_eq!(few[field::MORE], false);
    assert_eq!(few[field::ITEMS][0]["title"], "标题a");
}

#[test]
fn peers_carry_an_opaque_key_and_display() {
    let peer = PendingPeer {
        provider: ConnectorProvider::Telegram,
        account_id: "bot".into(),
        peer_id: "dm:1".into(),
        peer_type: "dm".into(),
        sender_id: "u1".into(),
        last_seen_at: 5,
        attempts: 2,
        display: "张三".into(),
    };
    let body = peers_body(&[peer]);
    let listed = &body[field::PEERS][0];
    let key = listed["key"].as_str().expect("key");
    assert_eq!(
        inbox_key::decode(key),
        Some(("bot".to_owned(), "dm:1".to_owned()))
    );
    assert_eq!(listed["provider"], "telegram");
    assert_eq!(listed["display"], "张三");
    assert!(listed.get("sender_id").is_none() && listed.get("peer_id").is_none());
}

#[test]
fn resolve_rejects_bad_keys_and_decisions() {
    let key = inbox_key::encode("bot", "dm:1");
    let args = resolve_args(&json!({ "key": key, "decision": "approve" })).expect("args");
    assert_eq!(args, ("bot".to_owned(), "dm:1".to_owned(), true));
    let ignore = resolve_args(&json!({ "key": key, "decision": "ignore" })).expect("args");
    assert!(!ignore.2);
    let whole_account = inbox_key::encode("bot", "");
    for body in [
        json!({ "key": whole_account, "decision": "ignore" }),
        json!({ "key": "%%%", "decision": "ignore" }),
        json!({ "decision": "ignore" }),
        json!({ "key": key, "decision": "later" }),
        json!({ "key": key }),
    ] {
        let failed = resolve_args(&body).expect_err("bad request");
        assert_eq!(failed.code, code::BAD_REQUEST, "{body}");
    }
    assert!(handles(types::CHANNEL_PEER_RESOLVE) && !handles("folder.create"));
}
