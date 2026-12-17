//! 发起人显示名（待办历史 F5）：只出有名字、任务还在的；同一任务取最新一条。

use super::*;
use crate::issues::model::{Activity, AssigneeKind, IssueSource, Phase, ReviewerKind};
use crate::issues::store::migrate;

const ISSUE: &str = "issue-1";
const OTHER_ISSUE: &str = "issue-2";
const GONE_ISSUE: &str = "issue-gone";

fn conn() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    conn
}

fn insert_issue(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO issue (id, title, description, acceptance, priority, source, assignee_kind,
             reviewer_kind, merge_on_accept, phase, activity, activity_at, created_at, updated_at)
         VALUES (?1, ?1, '', '', 1, ?2, ?3, ?4, 0, ?5, ?6, 0, 0, 0)",
        rusqlite::params![
            id,
            IssueSource::Manual.as_str(),
            AssigneeKind::SelfUser.as_str(),
            ReviewerKind::Human.as_str(),
            Phase::Open.as_str(),
            Activity::Idle.as_str(),
        ],
    )
    .unwrap();
}

fn insert_intake(conn: &Connection, id: &str, issue: &str, display: Option<&str>, at: i64) {
    conn.execute(
        "INSERT INTO issue_intake (id, source, link, external_thread_id, comment_id,
             external_updated_at, actor, actor_is_bot, directed, strength, title, text,
             state, judge_state, suggestion, cap_tier, created_at, updated_at, actor_display, issue_id)
         VALUES (?1, 'colleague', '', ?1, '', 0, 'u-1', 0, 1, 'explicit', 't', 't',
             'accepted', 'done', 'unknown', 'commit', ?2, ?2, ?3, ?4)",
        rusqlite::params![id, at, display, issue],
    )
    .unwrap();
}

#[test]
fn latest_named_intake_per_live_issue() {
    let conn = conn();
    insert_issue(&conn, ISSUE);
    insert_issue(&conn, OTHER_ISSUE);
    insert_intake(&conn, "k1", ISSUE, Some("旧名"), 1);
    insert_intake(&conn, "k2", ISSUE, Some("  张三 "), 2);
    insert_intake(&conn, "k3", ISSUE, Some("   "), 3);
    insert_intake(&conn, "k4", OTHER_ISSUE, None, 4);
    insert_intake(&conn, "k5", GONE_ISSUE, Some("李四"), 5);
    let names = list(&conn).unwrap();
    assert_eq!(
        names,
        vec![IssueActorName {
            issue_id: ISSUE.to_owned(),
            actor_display: "张三".to_owned(),
        }]
    );
}
