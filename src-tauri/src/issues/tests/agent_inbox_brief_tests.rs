//! Agent 待办工具「我在做的」「等我验收」的筛选口径（接口 §2.2）。

use crate::issues::agent_inbox_brief::{
    doing, review, review_item, BriefAssigneeKind, ReviewVia, ThreadTitles,
};
use crate::issues::codes::ISSUE_REVIEW_NOT_PENDING;
use crate::issues::model::IssueRecord;
use crate::issues::untrusted::BOUNDARY_PREFIX;
use rusqlite::Connection;
use serde_json::{json, Value};

const THIS_THREAD: &str = "t-this";

struct Titles;

impl ThreadTitles for Titles {
    fn title(&self, thread_id: &str) -> Option<String> {
        (thread_id == THIS_THREAD).then(|| "本对话".to_owned())
    }
}

/// 测试用任务：本人建、本人负责、空闲；`patch` 叠在顶层，`colleague` 叠在派任务映射上（派出方、待接受）。
pub(super) fn record(id: &str, patch: Value, colleague: Option<Value>) -> IssueRecord {
    let mut base = json!({
        "id": id, "title": "修登录", "description": "", "acceptance": "", "priority": 1,
        "dueAt": null, "source": "manual", "type": null, "sourceLink": null, "intakeId": null,
        "dispatchedBySelf": true, "assigneeKind": "self", "assigneeThreadId": null,
        "reviewerKind": "human", "reviewerThreadId": null, "mergeOnAccept": false,
        "phase": "open", "activity": "idle", "activityAt": 100, "replyAt": null,
        "question": null, "escalationTier": null, "escalationDetail": null,
        "hostRestarted": false, "stopped": false, "endedBy": null, "outcome": null,
        "endReason": null, "endedAt": null, "deliveredSeq": 0, "createdAt": 50,
        "updatedAt": 100, "status": "idle", "colleague": null, "selfStartedAt": null
    });
    for (key, value) in patch.as_object().unwrap() {
        base[key] = value.clone();
    }
    if let Some(info) = colleague {
        let mut row = json!({
            "shareUuid": "share-1", "requestId": "req-1", "role": "assigner",
            "assigneeUserUuid": "u-alice", "assigneeDisplay": "Alice", "status": "pending",
            "statusAt": 300, "reason": null, "reasonCode": null, "suggestUserUuid": null,
            "submittedSummary": null, "startedAt": null
        });
        for (key, value) in info.as_object().unwrap() {
            row[key] = value.clone();
        }
        base["colleague"] = row;
    }
    serde_json::from_value(base).unwrap()
}

fn sample() -> Vec<IssueRecord> {
    vec![
        record("self-doing", json!({ "updatedAt": 200 }), None),
        record(
            "agent-doing",
            json!({ "assigneeKind": "agent", "assigneeThreadId": THIS_THREAD, "status": "running",
                    "activity": "running", "updatedAt": 400 }),
            None,
        ),
        record(
            "agent-submitted",
            json!({ "assigneeKind": "agent", "assigneeThreadId": "t-other",
                    "status": "awaiting_review", "activity": "submitted", "activityAt": 500 }),
            None,
        ),
        record(
            "colleague-submitted",
            json!({ "assigneeKind": "colleague" }),
            Some(json!({ "status": "submitted", "statusAt": 450 })),
        ),
        record("declined", json!({}), Some(json!({ "status": "declined" }))),
        record(
            "ended",
            json!({ "phase": "ended", "status": "ended" }),
            None,
        ),
        record(
            "escalation",
            json!({ "assigneeKind": "agent", "assigneeThreadId": "t-other",
                    "status": "awaiting_review", "escalationTier": "push_pr" }),
            None,
        ),
    ]
}

fn threads() -> Vec<String> {
    vec![THIS_THREAD.to_owned()]
}

#[test]
fn doing_lists_self_and_thread_owned_open_tasks_only() {
    let conn = Connection::open_in_memory().unwrap();
    let found = doing(&conn, &sample(), &threads(), &Titles);
    let ids: Vec<&str> = found.iter().map(|b| b.issue_id.as_str()).collect();
    assert_eq!(
        ids,
        ["agent-doing", "self-doing", "escalation"],
        "最近有动静的在前；越档待批仍算在做，不含被拒回、等我验收、派给同事、已结束"
    );
    let agent = &found[0].assignee;
    assert_eq!(agent.kind, BriefAssigneeKind::Thread);
    assert_eq!(agent.display, "本对话");
    assert!(agent.current_thread);
}

#[test]
fn review_lists_colleague_hand_backs_and_human_reviews() {
    let conn = Connection::open_in_memory().unwrap();
    let found = review(&conn, &sample(), &threads(), &Titles);
    let rows: Vec<(&str, Option<ReviewVia>, Option<i64>)> = found
        .iter()
        .map(|b| (b.issue_id.as_str(), b.review_via, b.submitted_at))
        .collect();
    assert_eq!(
        rows,
        [
            ("colleague-submitted", Some(ReviewVia::Colleague), Some(450)),
            ("agent-submitted", Some(ReviewVia::Thread), Some(500)),
        ]
    );
    let by = found[0].submitted_by.as_ref().unwrap();
    assert_eq!(by.kind, BriefAssigneeKind::Colleague);
    assert!(
        by.display.contains(BOUNDARY_PREFIX),
        "同事名是别人写的，包边界"
    );
}

#[test]
fn handed_back_delivery_is_not_mine_to_review() {
    let conn = Connection::open_in_memory().unwrap();
    let handed = record(
        "handed",
        json!({ "assigneeKind": "agent", "assigneeThreadId": THIS_THREAD,
                "status": "awaiting_review", "activity": "submitted" }),
        Some(json!({ "role": "assignee", "status": "submitted" })),
    );
    let handed = std::slice::from_ref(&handed);
    assert!(review(&conn, handed, &threads(), &Titles).is_empty());
    let error = review_item(&conn, handed, "handed", &threads(), &Titles).unwrap_err();
    assert_eq!(error.code, ISSUE_REVIEW_NOT_PENDING);
}

#[test]
fn review_card_preview_is_raw_and_follows_review_via() {
    use crate::issues::agent_inbox_card::of_review;
    let all = sample();
    let colleague = all.iter().find(|i| i.id == "colleague-submitted").unwrap();
    let card = of_review(colleague, &Titles);
    assert_eq!(
        (card.title.as_str(), card.from.as_str()),
        ("修登录", "Alice")
    );
    let mut thread = all
        .iter()
        .find(|i| i.id == "agent-submitted")
        .unwrap()
        .clone();
    thread.assignee_thread_id = Some(THIS_THREAD.to_owned());
    assert_eq!(of_review(&thread, &Titles).from, "本对话");
}
