//! Agent 待办工具「等我接」（接口 §7.1）：确认卡上「接受后的执行方式」与宿主 `exec_cap_choice` 的
//! 默认值同一口径；自动接收的条目调 accept / decline 回 `ISSUE_ITEM_NOT_PENDING`；截断与不可信边界。

use super::agent_inbox_brief_tests::record;
use crate::issues::agent_inbox::{
    all_items, clamp_limit, inbox_item, limited, list_inbox, InboxOffer, ItemIntent,
    LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX,
};
use crate::issues::assigner_relation::Relation;
use crate::issues::codes::{ISSUE_ITEM_NOT_FOUND, ISSUE_ITEM_NOT_PENDING, ISSUE_ITEM_UNSUPPORTED};
use crate::issues::dispatch_allowlist::Standing;
use crate::issues::exec_cap_choice::{default_from, ExecChoice, ExecDefaultReason};
use crate::issues::intake::types::IntakeItem;
use crate::issues::pending_item::{PendingOffer, AUTO_ACCEPTED_WINDOW_MS};
use crate::issues::untrusted::BOUNDARY_PREFIX;
use rusqlite::Connection;
use serde_json::json;

const NOW: i64 = 1_795_000_000_000;
const SHARE: &str = "s-boss";

fn offer(relation: Relation) -> InboxOffer {
    InboxOffer {
        offer: PendingOffer {
            share_uuid: SHARE.into(),
            title: "整理发版清单".into(),
            assigner_uuid: "u-boss".into(),
            assigner_name: "陈思远".into(),
            created_at: NOW - 1_000,
        },
        relation,
    }
}

fn auto_accepted_intake() -> IntakeItem {
    serde_json::from_value(json!({
        "id": "in-auto", "source": "github", "link": "https://github.com/a/b/issues/1",
        "externalThreadId": "github:a/b#1", "actor": "octocat", "actorDisplay": null,
        "actorIsBot": false, "directed": true, "strength": "inferred", "title": "白屏",
        "text": "看下", "note": null, "type": null, "state": "accepted", "judgeState": "done",
        "judgeErrorCode": null, "suggestion": "accept", "suggestedTitle": null,
        "suggestedScope": null, "evidence": [], "rules": [], "wouldAccept": true,
        "capTier": "commit", "issueId": "iss-9", "decidedBy": "auto", "decisionReason": null,
        "decidedAt": NOW - AUTO_ACCEPTED_WINDOW_MS / 2, "replyState": null, "replyAttempts": 0,
        "replyEffectId": null, "createdAt": NOW - AUTO_ACCEPTED_WINDOW_MS / 2,
        "updatedAt": NOW, "agent": null, "handoffAllowed": true
    }))
    .unwrap()
}

#[test]
fn exec_default_matches_manual_accept_rules() {
    let cases = [
        (
            Relation::Superior,
            Standing::Absent,
            ExecChoice::Allow,
            ExecDefaultReason::VerticalSuperior,
        ),
        (
            Relation::NotSuperior,
            Standing::Allowlisted,
            ExecChoice::Allow,
            ExecDefaultReason::Allowlisted,
        ),
        (
            Relation::NotSuperior,
            Standing::Lapsed,
            ExecChoice::Deny,
            ExecDefaultReason::AllowlistLapsed,
        ),
        (
            Relation::Unknown,
            Standing::Absent,
            ExecChoice::Deny,
            ExecDefaultReason::RelationUnknown,
        ),
        (
            Relation::Unknown,
            Standing::Lapsed,
            ExecChoice::Deny,
            ExecDefaultReason::RelationUnknown,
        ),
        (
            Relation::NotSuperior,
            Standing::Absent,
            ExecChoice::Deny,
            ExecDefaultReason::NotAllowlisted,
        ),
    ];
    for (related, standing, value, reason) in cases {
        let found = default_from(related, || standing);
        assert_eq!(
            (found.value, found.reason),
            (value, reason),
            "{related:?} / {standing:?}"
        );
    }
}

#[test]
fn card_preview_follows_assigner_relation_not_agent_input() {
    let conn = Connection::open_in_memory().unwrap();
    let superior = all_items(&conn, &[offer(Relation::Superior)], &[], &[], NOW);
    let preview = superior[0].exec_preview.unwrap();
    assert!(preview.silent);
    assert_eq!(preview.reason, ExecDefaultReason::VerticalSuperior);
    // 关系没拉到、名单里也没有：按不允许，和接受后 `default_for` 的结果一样。
    let unknown = all_items(&conn, &[offer(Relation::Unknown)], &[], &[], NOW);
    let preview = unknown[0].exec_preview.unwrap();
    assert!(!preview.silent);
    assert_eq!(preview.reason, ExecDefaultReason::RelationUnknown);
}

#[test]
fn external_intake_preview_is_ask_each_time() {
    let conn = Connection::open_in_memory().unwrap();
    let mut pending = auto_accepted_intake();
    pending.id = "in-new".into();
    pending.state = crate::issues::intake::types::IntakeState::Pending;
    let items = all_items(&conn, &[], &[pending], &[], NOW);
    // observe 下「本来会接入」：只带标签，仍是待处理。
    assert!(items[0].item.would_accept);
    assert!(inbox_item(items.clone(), "external:in-new", Some(ItemIntent::Accept)).is_ok());
    let preview = items[0].exec_preview.unwrap();
    assert!(!preview.silent);
    assert_eq!(preview.reason, ExecDefaultReason::ExternalSource);
}

#[test]
fn auto_accepted_item_is_not_pending_and_carries_issue_id() {
    let conn = Connection::open_in_memory().unwrap();
    let items = all_items(&conn, &[], &[auto_accepted_intake()], &[], NOW);
    assert!(
        !items[0].item.would_accept,
        "已自动接收的不再带「会接收」标签"
    );
    for intent in [Some(ItemIntent::Accept), Some(ItemIntent::Decline), None] {
        let error = inbox_item(items.clone(), "external:in-auto", intent).unwrap_err();
        assert_eq!(error.code, ISSUE_ITEM_NOT_PENDING);
        assert_eq!(error.key.as_deref(), Some("iss-9"));
    }
    let error = inbox_item(items, "external:gone", None).unwrap_err();
    assert_eq!(error.code, ISSUE_ITEM_NOT_FOUND);
}

#[test]
fn declined_back_can_be_accepted_but_not_declined() {
    let conn = Connection::open_in_memory().unwrap();
    let issue = record("iss-back", json!({}), Some(json!({ "status": "declined" })));
    let items = all_items(&conn, &[], &[], &[issue], NOW);
    assert!(
        items[0].exec_preview.is_none(),
        "本人建的任务不受执行封顶约束"
    );
    let key = "declined_back:iss-back";
    assert!(inbox_item(items.clone(), key, Some(ItemIntent::Accept)).is_ok());
    let error = inbox_item(items, key, Some(ItemIntent::Decline)).unwrap_err();
    assert_eq!(error.code, ISSUE_ITEM_UNSUPPORTED);
}

#[test]
fn inbox_item_and_list_wrap_colleague_text() {
    let conn = Connection::open_in_memory().unwrap();
    let items = all_items(&conn, &[offer(Relation::Superior)], &[], &[], NOW);
    let found = inbox_item(items.clone(), &format!("colleague_task:{SHARE}"), None).unwrap();
    assert!(found.item.title.contains(BOUNDARY_PREFIX));
    assert!(found.item.from.display.contains(BOUNDARY_PREFIX));
    // 卡片题面给本人看的是原文（sidecar 不回给模型）。
    let card = crate::issues::agent_inbox_card::of_pending(&items[0].item);
    assert_eq!(
        (card.title.as_str(), card.from.as_str()),
        ("整理发版清单", "陈思远")
    );
    let listed = list_inbox(items, None);
    assert!(listed.items[0].item.title.contains(BOUNDARY_PREFIX));
}

#[test]
fn limit_defaults_caps_and_reports_more() {
    assert_eq!(clamp_limit(None), LIST_LIMIT_DEFAULT as usize);
    assert_eq!(clamp_limit(Some(0)), 1);
    assert_eq!(
        clamp_limit(Some(LIST_LIMIT_MAX + 1)),
        LIST_LIMIT_MAX as usize
    );
    let found = limited((0..60).collect::<Vec<_>>(), Some(LIST_LIMIT_MAX + 10));
    assert_eq!((found.items.len(), found.total, found.more), (50, 60, 10));
    assert!(found.note.unwrap().contains("10"));
    let found = limited(vec![1, 2], None);
    assert_eq!((found.more, found.note), (0, None));
}
