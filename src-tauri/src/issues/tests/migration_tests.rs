use crate::issues::colleague::schema::{
    migrate_colleague_task_table, COLLEAGUE_DISPATCH_TABLE, COLLEAGUE_TASK_TABLE,
};
use crate::issues::constants::{ISSUES_DB_FILE, ISSUES_SCHEMA_VERSION, RECOVERY_TABLES};
use crate::issues::store::{migrate, open};
use rusqlite::Connection;
use std::sync::{Arc, Barrier};

/// 同事派任务映射表这一档的起始版本（v7 → v8）。它不再是末档（Q272③a 的 `started_at` v9 与
/// Q242 待办附加列 v10 排在其后），
/// 所以不能用 `ISSUES_SCHEMA_VERSION - 1` 退回到它之前。
const BEFORE_COLLEAGUE_STEP: u32 = 7;

/// v12（0.4.7 外部平台）的三张表。
const EXT_ITEM_TABLE: &str = "issue_ext_item";
const EXT_DECISION_TABLE: &str = "issue_ext_decision";
const EXT_AUDIT_OUTBOX_TABLE: &str = "issue_ext_audit_outbox";
const EXT_TABLES: [&str; 3] = [EXT_ITEM_TABLE, EXT_DECISION_TABLE, EXT_AUDIT_OUTBOX_TABLE];

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn fresh_db_migrates_to_current_and_is_idempotent() {
    let mut conn = Connection::open_in_memory().unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    migrate(&mut conn).unwrap();
    for table in [
        "issue",
        "issue_link",
        "issue_history",
        "issue_delivery",
        "issue_mandate",
        "issue_mandate_revocation",
        "issue_audit",
        "issue_intake",
        "issue_intake_agent",
        "issue_intake_event",
        "issue_intake_cursor",
        "issue_intake_judging",
        "issue_side_effect",
        "issue_side_effect_receipt",
        "issue_intake_setting",
        "issue_sync_binding",
        "issue_sync_cursor",
        "issue_sync_map",
        "issue_sync_outbox",
        "issue_sync_receipt",
        "issue_sync_seen",
        "issue_sync_inbound",
        "issue_sync_conflict",
        COLLEAGUE_TASK_TABLE,
    ] {
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        assert!(exists, "{table}");
    }
}

#[test]
fn newer_db_is_refused_untouched() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&format!(
        "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO app_meta VALUES ('schema_version', '{}');",
        ISSUES_SCHEMA_VERSION + 1
    ))
    .unwrap();
    assert!(migrate(&mut conn).is_err());
    assert_eq!(version(&conn), (ISSUES_SCHEMA_VERSION + 1).to_string());
}

#[test]
fn concurrent_first_open_migrates_once() {
    let dir = tempfile::tempdir().unwrap();
    let root = Arc::new(dir.path().to_path_buf());
    let barrier = Arc::new(Barrier::new(4));
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let root = Arc::clone(&root);
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                open(&root).map(|_| ())
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap().unwrap();
    }
    let conn = Connection::open(dir.path().join(ISSUES_DB_FILE)).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [table],
        |row| row.get(0),
    )
    .unwrap()
}

/// Q175-D6：从上一版本（没有同事派任务映射表、已有任务数据）升级，数据保留、新表建好。
#[test]
fn upgrade_from_previous_version_keeps_data_and_adds_colleague_table() {
    let (_dir, mut conn) = super::fixtures::db();
    let issue = super::fixtures::create(&mut conn);
    conn.execute_batch(&format!(
        "DROP TABLE {COLLEAGUE_TASK_TABLE};
         UPDATE app_meta SET value = '{BEFORE_COLLEAGUE_STEP}' WHERE key = 'schema_version';"
    ))
    .unwrap();
    assert!(!table_exists(&conn, COLLEAGUE_TASK_TABLE));
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(table_exists(&conn, COLLEAGUE_TASK_TABLE));
    let kept = crate::issues::rows::get(&conn, &issue.id, super::fixtures::NOW).unwrap();
    assert_eq!(kept.record.title, issue.title);
    assert_eq!(kept.record.colleague, None);
}

/// 合并时这一档可能被顺延到更后的版本号：对已经有这张表的库再跑一遍不能出错，也不丢行。
#[test]
fn colleague_step_is_rerunnable_on_migrated_db() {
    let (_dir, mut conn) = super::fixtures::db();
    let issue = super::fixtures::create(&mut conn);
    conn.execute(
        "INSERT INTO issue_colleague_task (issue_id, share_uuid, request_id, role,
             assignee_user_uuid, status, status_at, created_at, updated_at)
         VALUES (?1, 'share-1', 'req-1', 'assigner', 'user-b', 'pending', 1, 1, 1)",
        [&issue.id],
    )
    .unwrap();
    for _ in 0..2 {
        let tx = conn.transaction().unwrap();
        migrate_colleague_task_table(&tx).unwrap();
        tx.commit().unwrap();
    }
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM issue_colleague_task", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 1);
    // 版本号被回退到这一档之前（顺延后从 D4a 的 v7 升级上来的情形）时，再迁移一遍也不出错。
    // 后面各档（含待办附加列）都先查列再加，重跑一遍无害。
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_COLLEAGUE_STEP.to_string()],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    let row = crate::issues::rows::get(&conn, &issue.id, super::fixtures::NOW).unwrap();
    assert_eq!(row.record.colleague.unwrap().share_uuid, "share-1");
}

#[test]
fn colleague_table_is_recovered() {
    assert!(RECOVERY_TABLES.contains(&COLLEAGUE_TASK_TABLE));
}

/// 派出前的预登记随 v8 一起建表；它属于当时的进程，数据找回不恢复。
#[test]
fn colleague_dispatch_table_is_created_but_not_recovered() {
    let (_dir, conn) = super::fixtures::db();
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [COLLEAGUE_DISPATCH_TABLE],
            |row| row.get(0),
        )
        .unwrap();
    assert!(exists);
    assert!(!RECOVERY_TABLES.contains(&COLLEAGUE_DISPATCH_TABLE));
}

/// v12 三张外部平台表都建好；快照与审计上传队列进数据找回，审批决定队列（要发给外部的命令）不进。
#[test]
fn ext_tables_recovery_follows_list_semantics() {
    let (_dir, conn) = super::fixtures::db();
    for table in EXT_TABLES {
        assert!(table_exists(&conn, table), "{table}");
    }
    assert!(RECOVERY_TABLES.contains(&EXT_ITEM_TABLE));
    assert!(RECOVERY_TABLES.contains(&EXT_AUDIT_OUTBOX_TABLE));
    assert!(!RECOVERY_TABLES.contains(&EXT_DECISION_TABLE));
    // 快照回指待接入与任务：排在它们之后。
    let pos = |name: &str| RECOVERY_TABLES.iter().position(|t| *t == name).unwrap();
    assert!(pos("issue") < pos(EXT_ITEM_TABLE));
    assert!(pos("issue_intake") < pos(EXT_ITEM_TABLE));
}
