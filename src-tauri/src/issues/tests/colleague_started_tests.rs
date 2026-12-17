//! Q272③a：接收方本机「开始做 / 撤回开始」。只改 `started_at`，远端状态一变（回写）就清空；
//! 打回后能再开始；已提交不能开始；改完调上传钩子；没有 started_at 时行为不变。

use super::fixtures::{create, db, NOW};
use crate::collab_types::task_views::ShareTaskState;
use crate::issues::colleague::constants::status;
use crate::issues::colleague::remote::apply;
use crate::issues::colleague::started::{mark, may_start, StartMark};
use crate::issues::colleague::store::{by_issue, clear_started};
use crate::issues::colleague::upload_hook::ColleagueUploadHook;
use crate::issues::model::{Outcome, Phase};
use crate::issues::{lifecycle, rows};
use rusqlite::Connection;
use std::sync::Mutex;

const SHARE: &str = "share-start";

#[derive(Default)]
struct Recorder(Mutex<Vec<String>>);

impl ColleagueUploadHook for Recorder {
    fn mark_now(&self, _conn: &Connection, issue_id: &str) {
        self.0.lock().unwrap().push(issue_id.to_owned());
    }
}

fn mapped(conn: &mut Connection, role: &str, task_status: &str) -> String {
    let issue = create(conn);
    conn.execute(
        "INSERT INTO issue_colleague_task (issue_id, share_uuid, request_id, role,
             assignee_user_uuid, status, status_at, created_at, updated_at)
         VALUES (?1, ?2, 'req-1', ?3, 'user-a', ?4, 1, 1, 1)",
        rusqlite::params![issue.id, SHARE, role, task_status],
    )
    .unwrap();
    issue.id
}

fn started_of(conn: &Connection, id: &str) -> Option<i64> {
    by_issue(conn, id).unwrap().unwrap().info.started_at
}

fn remote(task_status: &str, at: &str) -> ShareTaskState {
    ShareTaskState {
        request_id: "req-1".into(),
        status: task_status.into(),
        status_at: Some(at.into()),
        reason: Some("再改改".into()),
        ..ShareTaskState::default()
    }
}

#[test]
fn start_then_unstart_sets_and_clears_column_and_calls_hook() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::ACCEPTED);
    let hook = Recorder::default();
    let before = rows::get(&conn, &id, NOW).unwrap().record;
    mark(&conn, SHARE, StartMark::Start, &hook, NOW).unwrap();
    assert_eq!(started_of(&conn, &id), Some(NOW));
    let after = rows::get(&conn, &id, NOW).unwrap().record;
    assert_eq!(after.colleague.as_ref().unwrap().started_at, Some(NOW));
    // 不碰任务本身的 phase / activity。
    assert_eq!(after.phase, before.phase);
    assert_eq!(after.activity, before.activity);
    mark(&conn, SHARE, StartMark::Unstart, &hook, NOW + 1).unwrap();
    assert_eq!(started_of(&conn, &id), None);
    // 再撤回一次：幂等，不再调钩子。
    mark(&conn, SHARE, StartMark::Unstart, &hook, NOW + 2).unwrap();
    assert_eq!(hook.0.lock().unwrap().as_slice(), [id.clone(), id]);
}

#[test]
fn write_back_with_status_change_clears_started() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::ACCEPTED);
    let hook = Recorder::default();
    mark(&conn, SHARE, StartMark::Start, &hook, NOW).unwrap();
    let tx = conn.transaction().unwrap();
    apply(
        &tx,
        SHARE,
        &remote(status::SUBMITTED, "2030-01-01T00:00:00Z"),
        NOW,
    )
    .unwrap();
    tx.commit().unwrap();
    assert_eq!(started_of(&conn, &id), None);
}

#[test]
fn can_start_again_after_returned() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::SUBMITTED);
    let hook = Recorder::default();
    assert!(mark(&conn, SHARE, StartMark::Start, &hook, NOW).is_err());
    let tx = conn.transaction().unwrap();
    apply(
        &tx,
        SHARE,
        &remote(status::RETURNED, "2030-01-01T00:00:00Z"),
        NOW,
    )
    .unwrap();
    tx.commit().unwrap();
    mark(&conn, SHARE, StartMark::Start, &hook, NOW + 1).unwrap();
    assert_eq!(started_of(&conn, &id), Some(NOW + 1));
}

#[test]
fn start_is_refused_when_already_started_or_assigner() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::RETURNED);
    let hook = Recorder::default();
    mark(&conn, SHARE, StartMark::Start, &hook, NOW).unwrap();
    assert!(!may_start(
        &by_issue(&conn, &id).unwrap().unwrap(),
        Phase::Open
    ));
    assert!(mark(&conn, SHARE, StartMark::Start, &hook, NOW + 1).is_err());
    let (_dir2, mut other) = db();
    mapped(&mut other, "assigner", status::ACCEPTED);
    assert!(mark(&other, SHARE, StartMark::Start, &hook, NOW).is_err());
    assert!(mark(&other, SHARE, StartMark::Unstart, &hook, NOW).is_err());
}

#[test]
fn start_is_refused_once_local_task_is_closed() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::ACCEPTED);
    let row = by_issue(&conn, &id).unwrap().unwrap();
    assert!(may_start(&row, Phase::Open));
    lifecycle::close(&mut conn, &id, Outcome::Completed, "", NOW).unwrap();
    assert!(!may_start(&row, Phase::Ended));
    let hook = Recorder::default();
    assert!(mark(&conn, SHARE, StartMark::Start, &hook, NOW + 1).is_err());
    assert_eq!(started_of(&conn, &id), None);
    assert!(hook.0.lock().unwrap().is_empty());
}

#[test]
fn clear_started_is_callable_on_its_own() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::ACCEPTED);
    assert!(!clear_started(&conn, &id, NOW).unwrap());
    mark(&conn, SHARE, StartMark::Start, &Recorder::default(), NOW).unwrap();
    assert!(clear_started(&conn, &id, NOW + 1).unwrap());
    assert_eq!(started_of(&conn, &id), None);
}

#[test]
fn no_started_at_keeps_mapping_unchanged() {
    let (_dir, mut conn) = db();
    let id = mapped(&mut conn, "assignee", status::ACCEPTED);
    let record = rows::get(&conn, &id, NOW).unwrap().record;
    let info = record.colleague.unwrap();
    assert_eq!(info.started_at, None);
    assert_eq!(info.status, status::ACCEPTED);
}
