//! 回写来源（Q175-D4）的迁移：新库与「上一版本 + 存量行」两条路径，可重复执行。
//! 版本号一律引用 `ISSUES_SCHEMA_VERSION`，不写死。

use crate::issues::constants::ISSUES_SCHEMA_VERSION;
use crate::issues::intake::channel_constants::EFFECT_KIND_REJECT_NOTICE;
use crate::issues::intake::dedupe_key::EffectKind;
use crate::issues::intake::writeback_queue;
use crate::issues::intake::writeback_schema::migrate_side_effect_kind;
use crate::issues::store::migrate;
use rusqlite::Connection;

const NOW: i64 = 1_700_000_000_000;
/// 回写来源这一档的起始版本（v6 → v7）。它不再是末档（Q175-D6 同事派任务 v8 排在其后），
/// 所以不能用 `ISSUES_SCHEMA_VERSION - 1` 退回到它之前。
const BEFORE_WRITEBACK_STEP: u32 = 6;

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn has_column(conn: &Connection, column: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('issue_side_effect') WHERE name = ?1)",
        [column],
        |row| row.get(0),
    )
    .unwrap()
}

fn has_index(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master
             WHERE type = 'index' AND name = 'idx_issue_side_effect_issue')",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

/// 退回这一档之前的形状：去掉这一档加的索引与两列，版本号回到 `BEFORE_WRITEBACK_STEP`，再放一条存量拒绝通知。
fn previous_db_with_row(effect_id: &str) -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    conn.execute_batch(
        "DROP INDEX idx_issue_side_effect_issue;
         ALTER TABLE issue_side_effect DROP COLUMN kind;
         ALTER TABLE issue_side_effect DROP COLUMN issue_id;",
    )
    .unwrap();
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_WRITEBACK_STEP.to_string()],
    )
    .unwrap();
    assert!(!has_column(&conn, "kind"));
    conn.execute(
        "INSERT INTO issue_side_effect (id, intake_id, source, target, body, state,
             next_attempt_at, created_at, updated_at)
         VALUES (?1, 'trg_old', 'github', 'o/r#1', '已拒绝', 'failed', ?2, ?2, ?2)",
        rusqlite::params![effect_id, NOW],
    )
    .unwrap();
    conn
}

#[test]
fn fresh_db_has_kind_and_issue_columns() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_column(&conn, "kind"));
    assert!(has_column(&conn, "issue_id"));
    assert!(has_index(&conn));
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
}

#[test]
fn previous_version_with_rows_upgrades_and_keeps_old_rows_as_reject_notices() {
    let mut conn = previous_db_with_row("eff_old");
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(has_index(&conn));
    let row = writeback_queue::get(&conn, "eff_old").unwrap();
    assert_eq!(row.kind, EffectKind::RejectNotice);
    assert_eq!(row.kind.as_str(), EFFECT_KIND_REJECT_NOTICE);
    assert_eq!(row.issue_id, None);
    assert_eq!(row.body, "已拒绝");
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
}

#[test]
fn the_step_is_idempotent_when_columns_already_exist() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    let tx = conn.transaction().unwrap();
    migrate_side_effect_kind(&tx).unwrap();
    migrate_side_effect_kind(&tx).unwrap();
    tx.commit().unwrap();
    assert!(has_column(&conn, "kind"));
    // 版本号回退到这一档之前再迁一次（模拟合并时把这一档顺延到别的迁移之后）：照样成功，不重复加列。
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_WRITEBACK_STEP.to_string()],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
}
