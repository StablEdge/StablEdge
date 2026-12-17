//! 任务类型（Q175）：迁移（空库新建、从上一版升级、重跑幂等）、研判建议类型、接入带类型。

use super::fixtures::{create_with, db, NOW};
use super::intake_agent_fixtures::{created, todo, user_db};
use super::intake_fixtures::*;
use crate::issues::constants::ISSUES_SCHEMA_VERSION;
use crate::issues::intake::decide::{self, Decider};
use crate::issues::intake::flow::apply_judgement;
use crate::issues::intake::judge::{self, validate};
use crate::issues::intake::judge_client::JudgeError;
use crate::issues::intake::store;
use crate::issues::intake::types::{IntakeAcceptInput, IntakeMode, IntakeStrength};
use crate::issues::issue_type::TYPE_COLUMN;
use crate::issues::mandate::Policy;
use crate::issues::model::IssueType;
use crate::issues::rows;
use crate::issues::store::migrate;
use rusqlite::Connection;

const TYPED_TABLES: [&str; 2] = ["issue", "issue_intake"];
/// 任务类型这一档的起始版本（v5 → v6）。它不再是末档（回写来源 v7 排在其后），
/// 所以不能用 `ISSUES_SCHEMA_VERSION - 1` 退回到它之前。
const BEFORE_TYPE_STEP: u32 = 5;

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn has_type_column(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, TYPE_COLUMN],
        |row| row.get(0),
    )
    .unwrap()
}

fn set_version(conn: &Connection, value: u32) {
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [value.to_string()],
    )
    .unwrap();
}

#[test]
fn fresh_db_has_nullable_type_columns() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    for table in TYPED_TABLES {
        assert!(has_type_column(&conn, table), "{table}");
    }
}

/// 从上一版本升级：老任务、老待接入的类型为空；再迁一次不报错。
#[test]
fn previous_version_upgrades_with_null_type() {
    let (_dir, mut conn) = db();
    let issue = create_with(&mut conn, |_| {});
    save(&conn, &settings_with(IntakeMode::Observe));
    let intake = queued_id(submit(&mut conn, false, trigger(IntakeStrength::Explicit)));
    for table in TYPED_TABLES {
        conn.execute_batch(&format!("ALTER TABLE {table} DROP COLUMN {TYPE_COLUMN};"))
            .unwrap();
    }
    set_version(&conn, BEFORE_TYPE_STEP);
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    let record = rows::get(&conn, &issue.id, NOW).unwrap().record;
    assert_eq!(record.issue_type, None);
    assert_eq!(store::get(&conn, &intake).unwrap().item.issue_type, None);
    migrate(&mut conn).unwrap();
}

/// 档位号挪动后这一档可能在列已存在时再跑一次：先查列，不重复加。
#[test]
fn type_step_reruns_safely_when_columns_exist() {
    let (_dir, mut conn) = db();
    set_version(&conn, BEFORE_TYPE_STEP);
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    for table in TYPED_TABLES {
        assert!(has_type_column(&conn, table), "{table}");
    }
}

#[test]
fn create_stores_chosen_type_or_null() {
    let (_dir, mut conn) = db();
    let typed = create_with(&mut conn, |i| i.issue_type = Some(IssueType::Finance));
    assert_eq!(typed.issue_type, Some(IssueType::Finance));
    let plain = create_with(&mut conn, |_| {});
    assert_eq!(plain.issue_type, None);
    conn.execute("UPDATE issue SET type = 'bogus' WHERE id = ?1", [&plain.id])
        .unwrap();
    assert_eq!(
        rows::get(&conn, &plain.id, NOW).unwrap().record.issue_type,
        None
    );
}

#[test]
fn judge_type_keeps_only_known_keys() {
    let ok = validate(&accept_all(), BODY).unwrap();
    assert_eq!(ok.suggested_type, Some(IssueType::Code));
    for (raw, expected) in [
        (Some(" meeting ".to_owned()), Some(IssueType::Meeting)),
        (Some("bug".to_owned()), None),
        (Some("Code".to_owned()), None),
        (Some(String::new()), None),
        (None, None),
    ] {
        let mut judged = accept_all();
        judged.suggested_type = raw.clone();
        let checked = validate(&judged, BODY).unwrap();
        assert_eq!(checked.suggested_type, expected, "{raw:?}");
    }
}

fn judged_intake(conn: &mut Connection, raw: Result<judge::RawJudgement, JudgeError>) -> String {
    save(conn, &settings_with(IntakeMode::Observe));
    let id = queued_id(submit(conn, false, trigger(IntakeStrength::Explicit)));
    assert_eq!(store::get(conn, &id).unwrap().item.issue_type, None);
    judge::claim(conn, NOW, 8).unwrap();
    apply_judgement(conn, &id, raw, &Policy::current(), NOW).unwrap();
    id
}

#[test]
fn judged_type_is_stored_and_carried_into_issue() {
    let (_dir, mut conn) = db();
    let id = judged_intake(&mut conn, Ok(accept_all()));
    assert_eq!(
        store::get(&conn, &id).unwrap().item.issue_type,
        Some(IssueType::Code)
    );
    let policy = Policy::current();
    let input = IntakeAcceptInput::default();
    let issue_id = decide::accept(&mut conn, &id, &input, Decider::SelfUser, &policy, NOW).unwrap();
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.issue_type, Some(IssueType::Code));
}

#[test]
fn user_changed_type_wins_on_accept() {
    let (_dir, mut conn) = db();
    let id = judged_intake(&mut conn, Ok(accept_all()));
    let input = IntakeAcceptInput {
        issue_type: Some(IssueType::Office),
        ..IntakeAcceptInput::default()
    };
    let policy = Policy::current();
    let issue_id = decide::accept(&mut conn, &id, &input, Decider::SelfUser, &policy, NOW).unwrap();
    let record = rows::get(&conn, &issue_id, NOW).unwrap().record;
    assert_eq!(record.issue_type, Some(IssueType::Office));
}

#[test]
fn failed_judgement_leaves_type_empty() {
    let (_dir, mut conn) = db();
    let id = judged_intake(&mut conn, Err(JudgeError::local("timeout")));
    assert_eq!(store::get(&conn, &id).unwrap().item.issue_type, None);
}

#[test]
fn agent_intake_type_is_empty() {
    let (_dir, mut conn) = db();
    let (_users_dir, users) = user_db();
    let id = created(&mut conn, &users, todo(|_| {}));
    assert_eq!(store::get(&conn, &id).unwrap().item.issue_type, None);
}
