//! Q242 v10：`issue` 加六列待办附加信息。v9 升 v10、旧数据保留、新列取默认值、重复执行不报错；
//! v9 已由 Q272③a 给派任务表加了 `started_at` 的库也能升上来、列与值不动。

use super::fixtures::{create, db, NOW};
use crate::issues::constants::ISSUES_SCHEMA_VERSION;
use crate::issues::store::migrate;
use crate::issues::todo_meta::{
    self, migrate_todo_meta_columns, TodoMeta, COL_DELETED, COL_EXECUTING_DEVICE, COL_PREV_STATUS,
    COL_PRIVATE, COL_ROLE, COL_SOURCE_TYPE,
};
use rusqlite::Connection;

/// 待办附加列这一档的起始版本（v9 → v10）。以后再加档时它不再是末档，
/// 所以不用 `ISSUES_SCHEMA_VERSION - 1` 退回到它之前。
const BEFORE_TODO_META_STEP: u32 = 9;
/// 待办附加列这一档迁到的版本号（v10）。Q307 的同步路由 v11 排在其后，这一档不再跟着
/// `ISSUES_SCHEMA_VERSION` 走，所以把版本号钉死。
const TODO_META_STEP: u32 = 10;
/// Q272③a 在 v9 给 `issue_colleague_task` 加的列（`colleague::schema::migrate_colleague_started_at`）。
const COLLEAGUE_TABLE: &str = "issue_colleague_task";
const STARTED_AT_COLUMN: &str = "started_at";
const STARTED_AT_VALUE: i64 = NOW - 1;
const ALL_COLUMNS: [&str; 6] = [
    COL_PRIVATE,
    COL_SOURCE_TYPE,
    COL_EXECUTING_DEVICE,
    COL_ROLE,
    COL_DELETED,
    COL_PREV_STATUS,
];

fn version(conn: &Connection) -> String {
    conn.query_row(
        "SELECT value FROM app_meta WHERE key = 'schema_version'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

fn has(conn: &Connection, column: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('issue') WHERE name = ?1)",
        [column],
        |row| row.get(0),
    )
    .unwrap()
}

fn has_in(conn: &Connection, table: &str, column: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
    .unwrap()
}

/// 从 `issue` 上去掉待办附加列（它们是 `ALTER TABLE ADD COLUMN` 加的，没有索引依赖，可以 DROP）。
fn drop_todo_meta_columns(conn: &Connection) {
    let mut drop = String::new();
    for column in ALL_COLUMNS {
        drop.push_str(&format!("ALTER TABLE issue DROP COLUMN {column};"));
    }
    conn.execute_batch(&drop).unwrap();
    assert!(ALL_COLUMNS.iter().all(|c| !has(conn, c)));
}

/// 把库退回到待办附加列之前：去掉六列、版本号写成起始版本。
fn rewind_before_todo_meta(conn: &Connection) {
    drop_todo_meta_columns(conn);
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_TODO_META_STEP.to_string()],
    )
    .unwrap();
}

fn drop_started_at(conn: &Connection) {
    conn.execute_batch(&format!(
        "ALTER TABLE {COLLEAGUE_TABLE} DROP COLUMN {STARTED_AT_COLUMN};"
    ))
    .unwrap();
    assert!(!has_in(conn, COLLEAGUE_TABLE, STARTED_AT_COLUMN));
}

/// 版本号已是末档、派任务表却缺 `started_at`（分支间来回装过）：打开时补上，版本号不动。
#[test]
fn v10_db_missing_started_at_gets_it_on_open() {
    let (_dir, mut conn) = db();
    drop_started_at(&conn);
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    migrate(&mut conn).unwrap();
    assert!(has_in(&conn, COLLEAGUE_TABLE, STARTED_AT_COLUMN));
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    // 再开一次：列已在，不报错。
    migrate(&mut conn).unwrap();
}

/// v9 库缺 `started_at`：v10 这一档顺带补上。
#[test]
fn v9_db_missing_started_at_gets_it_at_v10_step() {
    let (_dir, mut conn) = db();
    drop_started_at(&conn);
    rewind_before_todo_meta(&conn);
    migrate(&mut conn).unwrap();
    assert!(has_in(&conn, COLLEAGUE_TABLE, STARTED_AT_COLUMN));
    assert!(ALL_COLUMNS.iter().all(|c| has(&conn, c)));
}

/// 待办附加列正好是第 10 档（`STEPS[9]`，v9 → v10）：起始版本加一就是它，版本号钉死不下移。
/// 「这一档就是加六列的那一档」由下面的行为用例证明（见
/// `v11_step_does_not_add_todo_meta_columns`）；末档是哪一档由
/// `ext_sync_schema_tests::ext_tables_are_the_last_step` 负责。
#[test]
fn todo_meta_is_the_v10_step() {
    assert_eq!(BEFORE_TODO_META_STEP + 1, TODO_META_STEP);
}

/// 第 10 档就是待办附加列，v11 那档不管这六列：已到 v10 的库即使缺六列，再迁移到 v11
/// 也不会补回来（v10 → v11 只跑末档一档，它只建同步路由表）。
/// 配合 `v9_db_with_rows_upgrades_to_v10_with_default_columns`（v9 缺列升上来会补），
/// 两条一起说明：加这六列的只能是第 10 档，且它迁到 v10 为止。
#[test]
fn v11_step_does_not_add_todo_meta_columns() {
    let (_dir, mut conn) = db();
    drop_todo_meta_columns(&conn);
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [TODO_META_STEP.to_string()],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(
        ALL_COLUMNS.iter().all(|c| !has(&conn, c)),
        "v11 同步路由与 v12 外部平台表都不负责补待办附加列"
    );
}

#[test]
fn v9_db_with_started_at_upgrades_to_v10() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    rewind_before_todo_meta(&conn);
    // v9 已经建出 `started_at`；退回 v9 后写一条带值的映射。
    assert!(has_in(&conn, COLLEAGUE_TABLE, STARTED_AT_COLUMN));
    conn.execute(
        &format!(
            "INSERT INTO {COLLEAGUE_TABLE} (issue_id, share_uuid, request_id, role,
                 assignee_user_uuid, status, status_at, created_at, updated_at, {STARTED_AT_COLUMN})
             VALUES (?1, 'share-v9', 'req-v9', 'assignee', 'user-b', 'accepted', 1, 1, 1, ?2)"
        ),
        rusqlite::params![issue.id, STARTED_AT_VALUE],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(ALL_COLUMNS.iter().all(|c| has(&conn, c)));
    assert!(has_in(&conn, COLLEAGUE_TABLE, STARTED_AT_COLUMN));
    let started: i64 = conn
        .query_row(
            &format!("SELECT {STARTED_AT_COLUMN} FROM {COLLEAGUE_TABLE} WHERE issue_id = ?1"),
            [&issue.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(started, STARTED_AT_VALUE);
}

/// ③ 的 v9 起点（v8 → v9）。
const BEFORE_STARTED_STEP: u32 = 8;

/// v8 → v9 → v10 一路升上来：v9 那档按「列已在就跳过」，已有的 `started_at` 值不丢。
#[test]
fn v8_to_v10_keeps_existing_started_at() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    rewind_before_todo_meta(&conn);
    conn.execute(
        &format!(
            "INSERT INTO {COLLEAGUE_TABLE} (issue_id, share_uuid, request_id, role,
                 assignee_user_uuid, status, status_at, created_at, updated_at, {STARTED_AT_COLUMN})
             VALUES (?1, 'share-v8', 'req-v8', 'assignee', 'user-b', 'accepted', 1, 1, 1, ?2)"
        ),
        rusqlite::params![issue.id, STARTED_AT_VALUE],
    )
    .unwrap();
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_STARTED_STEP.to_string()],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(ALL_COLUMNS.iter().all(|c| has(&conn, c)));
    let started: i64 = conn
        .query_row(
            &format!("SELECT {STARTED_AT_COLUMN} FROM {COLLEAGUE_TABLE} WHERE issue_id = ?1"),
            [&issue.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(started, STARTED_AT_VALUE);
}

#[test]
fn v9_db_with_rows_upgrades_to_v10_with_default_columns() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    rewind_before_todo_meta(&conn);
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(ALL_COLUMNS.iter().all(|c| has(&conn, c)));
    let kept = crate::issues::rows::get(&conn, &issue.id, NOW).unwrap();
    assert_eq!(kept.record.title, issue.title);
    assert_eq!(
        todo_meta::get(&conn, &issue.id).unwrap(),
        Some(TodoMeta::default())
    );
}

#[test]
fn todo_meta_step_is_rerunnable() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    todo_meta::set_private(&conn, &issue.id, true, None).unwrap();
    for _ in 0..2 {
        let tx = conn.transaction().unwrap();
        migrate_todo_meta_columns(&tx).unwrap();
        tx.commit().unwrap();
    }
    conn.execute(
        "UPDATE app_meta SET value = ?1 WHERE key = 'schema_version'",
        [BEFORE_TODO_META_STEP.to_string()],
    )
    .unwrap();
    migrate(&mut conn).unwrap();
    assert_eq!(version(&conn), ISSUES_SCHEMA_VERSION.to_string());
    assert!(todo_meta::get(&conn, &issue.id).unwrap().unwrap().private);
}

#[test]
fn setters_round_trip_and_touch_only_when_asked() {
    let (_dir, mut conn) = db();
    let issue = create(&mut conn);
    todo_meta::set_mirror(
        &conn,
        &issue.id,
        Some("task"),
        Some("dev-x"),
        Some("assignee"),
    )
    .unwrap();
    todo_meta::set_deleted(&conn, &issue.id, true, None).unwrap();
    let meta = todo_meta::get(&conn, &issue.id).unwrap().unwrap();
    assert_eq!(meta.source_type.as_deref(), Some("task"));
    assert_eq!(meta.executing_device.as_deref(), Some("dev-x"));
    assert_eq!(meta.role.as_deref(), Some("assignee"));
    assert!(meta.deleted && !meta.private);
    let before = crate::issues::rows::get(&conn, &issue.id, NOW)
        .unwrap()
        .record
        .updated_at;
    assert_eq!(before, NOW);
    todo_meta::set_private(&conn, &issue.id, true, Some(NOW + 5)).unwrap();
    let after = crate::issues::rows::get(&conn, &issue.id, NOW)
        .unwrap()
        .record
        .updated_at;
    assert_eq!(after, NOW + 5);
    assert_eq!(todo_meta::get(&conn, "missing").unwrap(), None);
}
