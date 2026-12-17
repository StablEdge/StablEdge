//! `/secure/issue/inbox` 的请求解析与收件箱筛选。收件箱筛选读 UB 的 share，只在团队版测（Q-604 乙）。

use super::*;
#[cfg(not(feature = "me"))]
use crate::collab::share::views::ShareListItem;
#[cfg(not(feature = "me"))]
use crate::issues::assigner_relation::Relation;
#[cfg(not(feature = "me"))]
use crate::security::server::routes::issue_inbox_offers::offers_of;
#[cfg(not(feature = "me"))]
use serde_json::json;

#[test]
fn request_dispatches_on_action_and_has_no_write_actions() {
    let raw = r#"{"thread_id":"t","action":"list_inbox","limit":5}"#;
    let request: InboxRequest = serde_json::from_str(raw).unwrap();
    assert!(matches!(
        request.action,
        InboxAction::ListInbox { limit: Some(5) }
    ));
    assert!(request.action.needs_offers());
    let raw = r#"{"thread_id":"t","action":"list_review"}"#;
    let request: InboxRequest = serde_json::from_str(raw).unwrap();
    assert!(!request.action.needs_offers());
    for forbidden in [
        r#"{"thread_id":"t","action":"accept","item_key":"colleague_task:s"}"#,
        r#"{"thread_id":"t","action":"decline","item_key":"k","reason":"x"}"#,
        r#"{"thread_id":"t","action":"approve","issue_id":"k"}"#,
        r#"{"thread_id":"t","action":"return","issue_id":"k","reason":"x"}"#,
        r#"{"thread_id":"t","action":"inbox_item"}"#,
    ] {
        assert!(
            serde_json::from_str::<InboxRequest>(forbidden).is_err(),
            "{forbidden}"
        );
    }
}

#[cfg(not(feature = "me"))]
fn list_item(uuid: &str, status: &str, revoked: bool, superior: Option<bool>) -> ShareListItem {
    let relation = superior.map(|value| json!({ "is_vertical_superior": value, "basis": [] }));
    serde_json::from_value(json!({
        "share_uuid": uuid, "title": "整理清单", "created_at": "2026-11-19T02:00:00Z",
        "sender": { "user_uuid": "u-chen", "display_name": "陈思远" },
        "revoked": revoked,
        "task": { "status": status, "assigner_relation": relation },
    }))
    .unwrap()
}

#[cfg(not(feature = "me"))]
#[test]
fn offers_keep_pending_unrevoked_once_with_relation() {
    let items = [
        list_item("s-1", "pending", false, Some(true)),
        list_item("s-1", "pending", false, Some(true)),
        list_item("s-2", "pending", true, None),
        list_item("s-3", "accepted", false, None),
        list_item("s-4", "pending", false, None),
        list_item("s-5", "pending", false, Some(false)),
    ];
    let found = offers_of(&items);
    let rows: Vec<(&str, Relation)> = found
        .iter()
        .map(|f| (f.offer.share_uuid.as_str(), f.relation))
        .collect();
    assert_eq!(
        rows,
        [
            ("s-1", Relation::Superior),
            ("s-4", Relation::Unknown),
            ("s-5", Relation::NotSuperior),
        ]
    );
    assert!(found[0].offer.created_at > 0);
}
