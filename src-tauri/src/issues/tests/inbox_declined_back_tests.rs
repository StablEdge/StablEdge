//! 收件箱「需要我处理」含派出方被拒绝（用户 11-16 定，0.4.5 补齐）：我派给同事、对方拒绝后回到我手上
//! 的任务进收件箱计数（托盘、系统提醒读这个数）；改派、交给 Agent、自己开始做之后就不算；待接受不算。
//! 判定口径与前端 `colleague/assignerStatus.ts::isDeclinedBack` 共用金样
//! `src-tauri/tests/fixtures/issue_declined_back_cases.json`。

use super::colleague_fixtures::state;
use super::fixtures::{create, db, NOW};
use crate::issues::colleague::assign::{record_assigned, Assignee};
use crate::issues::colleague::constants::status;
use crate::issues::colleague::reassign::{reassign, ReassignTarget};
use crate::issues::colleague::remote::apply;
use crate::issues::mandate::Policy;
use crate::issues::model::{AssigneeKind, IssueRecord, IssueStatus};
use crate::issues::{rows, self_start, service};
use rusqlite::Connection;
use serde_json::Value;

const SHARE: &str = "s-declined";
const CASES: &str = include_str!("../../../tests/fixtures/issue_declined_back_cases.json");

/// 本人建的任务派给同事，派任务待接受。
fn assigned(conn: &mut Connection) -> String {
    let issue = create(conn);
    let assignee = Assignee {
        user_uuid: "u-bob".into(),
        display: "Bob".into(),
    };
    let task = state(status::PENDING, "2026-11-05T10:00:00Z");
    record_assigned(conn, &issue.id, SHARE, &assignee, &task, NOW).unwrap();
    issue.id
}

/// 派出去后同事拒绝了：宿主把负责人改回本人、回到空闲。
fn declined(conn: &mut Connection) -> String {
    let id = assigned(conn);
    let next = state(status::DECLINED, "2026-11-05T10:01:00Z");
    apply(conn, SHARE, &next, NOW).unwrap();
    id
}

fn inbox_ids(conn: &Connection) -> (u32, Vec<String>) {
    let inbox = service::inbox(conn, NOW).unwrap();
    assert_eq!(inbox.count as usize, inbox.items.len(), "计数就是列表长度");
    (inbox.count, inbox.items.into_iter().map(|i| i.id).collect())
}

#[test]
fn declined_back_counts_in_inbox() {
    let (_dir, mut conn) = db();
    let id = declined(&mut conn);
    let record = rows::get(&conn, &id, NOW).unwrap().record;
    assert_eq!(record.assignee_kind, AssigneeKind::SelfUser);
    assert_eq!(record.status, IssueStatus::Idle, "派生状态不变，仍是空闲");
    assert!(service::declined_back(&record));
    assert_eq!(inbox_ids(&conn), (1, vec![id]));
}

#[test]
fn pending_is_not_counted() {
    let (_dir, mut conn) = db();
    assigned(&mut conn);
    assert_eq!(inbox_ids(&conn).0, 0);
}

#[test]
fn reassigned_to_agent_is_no_longer_counted() {
    let (_dir, mut conn) = db();
    let id = declined(&mut conn);
    let target = ReassignTarget::Agent {
        thread_id: "t-2".into(),
        reviewer_kind: None,
        reviewer_thread_id: None,
        max_tier: None,
        allow_exec: false,
    };
    reassign(&conn, &id, &target, &Policy::current(), NOW + 1).unwrap();
    assert_eq!(inbox_ids(&conn).0, 0);
}

#[test]
fn self_started_is_no_longer_counted() {
    let (_dir, mut conn) = db();
    let id = declined(&mut conn);
    self_start::start(&mut conn, &id, NOW + 1).unwrap();
    assert_eq!(inbox_ids(&conn).0, 0);
}

fn merge(target: &mut Value, patch: Option<&Value>) {
    let (Some(target), Some(Value::Object(patch))) = (target.as_object_mut(), patch) else {
        return;
    };
    for (key, value) in patch {
        target.insert(key.clone(), value.clone());
    }
}

/// 金样：与前端 `assignerStatus.declinedGolden.test.ts` 读同一份，钉住两边口径一致。
#[test]
fn declined_back_matches_shared_golden() {
    let golden: Value = serde_json::from_str(CASES).unwrap();
    let cases = golden["cases"].as_array().unwrap();
    assert!(cases.len() >= 10);
    for case in cases {
        let mut record = golden["base"].clone();
        merge(&mut record, case.get("patch"));
        merge(&mut record["colleague"], case.get("colleaguePatch"));
        let record: IssueRecord = serde_json::from_value(record).unwrap();
        let expected = case["expected"].as_bool().unwrap();
        let name = case["name"].as_str().unwrap();
        assert_eq!(service::declined_back(&record), expected, "{name}");
        assert_eq!(service::needs_me(&record), expected, "{name}：收件箱计数");
    }
}
