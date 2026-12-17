//! v65 迁移：从 v64 升上来时原有数据保留、两张表的列与五个索引齐全、重复执行幂等、开库契约
//! 缺索引即失败；「最高一步」守护在 v67 的 `plugin_agent_run_version_tests.rs`。

use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::skill_bundle::SCHEMA_VERSION_SKILL_BUNDLE;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use tempfile::tempdir;

const THREAD_ID: &str = "keep-me";

fn columns(conn: &Connection, table: &str) -> Vec<String> {
    conn.prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([table], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn index_names(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

/// 把一个完整的新库退回 v64 的样子：去掉本迁移建的两张表，版本号写回 64。
fn downgrade_to_v64(conn: &Connection) {
    conn.execute_batch(&format!(
        "DROP TABLE {TABLE_THREAD_SCHEDULE}; DROP TABLE {TABLE_THREAD_SCHEDULE_RUN};"
    ))
    .unwrap();
    write_schema_version(conn, SCHEMA_VERSION_SKILL_BUNDLE).unwrap();
}

/// v65 不是最新一步：常量之间的关系在编译期就校验。
const _: () = assert!(SCHEMA_VERSION_THREAD_SCHEDULE < USER_SCHEMA_VERSION);

/// v65 紧接 v64；「最高一步」守护在 v68 的
/// `power_pack_version_tests::power_pack_is_the_latest_user_schema_step`。
#[test]
fn thread_schedule_follows_skill_bundle() {
    assert_eq!(
        SCHEMA_VERSION_THREAD_SCHEDULE,
        SCHEMA_VERSION_SKILL_BUNDLE + 1
    );
}

#[test]
fn opening_a_v64_database_upgrades_and_keeps_existing_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
         VALUES (?1, '旧对话', '{\"k\":1}', 42, 0, 'ws-1')",
        [THREAD_ID],
    )
    .unwrap();
    downgrade_to_v64(&conn);
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_SKILL_BUNDLE
    );
    let threads_before = count(&conn, "thread");
    drop(conn);

    let reopened = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&reopened).unwrap(), USER_SCHEMA_VERSION);
    assert_eq!(count(&reopened, "thread"), threads_before);
    // `thread.updated_at` 自 v2 起是 TEXT 列，整数写入后按文本存；读法与 recall / data_recovery 一致。
    let kept: (String, String, i64, Option<String>) = reopened
        .query_row(
            "SELECT title, meta_json, CAST(updated_at AS INTEGER), workspace_uuid \
             FROM thread WHERE id = ?1",
            [THREAD_ID],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        kept,
        (
            "旧对话".to_owned(),
            "{\"k\":1}".to_owned(),
            42,
            Some("ws-1".to_owned())
        )
    );
    assert_eq!(
        columns(&reopened, TABLE_THREAD_SCHEDULE),
        THREAD_SCHEDULE_COLUMNS
    );
    assert_eq!(
        columns(&reopened, TABLE_THREAD_SCHEDULE_RUN),
        THREAD_SCHEDULE_RUN_COLUMNS
    );
    let indexes = index_names(&reopened);
    for index in THREAD_SCHEDULE_INDEX_CONTRACTS {
        assert!(indexes.iter().any(|name| name == index), "missing {index}");
    }
    assert_eq!(THREAD_SCHEDULE_INDEX_CONTRACTS.len(), 5);
}

/// 连续跑两次不报错、本表已有数据不变（迁移只做加法）。
#[test]
fn migration_runs_twice_and_keeps_schedule_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO thread_schedule (id, thread_id, title, prompt, rule_kind, rule_expr, \
         timezone, target, permission_profile, status, confirmed_at, created_at, updated_at) \
         VALUES ('ts_1', 't', '日报', 'p', 'daily', '09:00', 'UTC', 'origin_thread', \
         'read-only', 'active', 1, 1, 1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO thread_schedule_run (id, schedule_id, source_thread_id, title_snapshot, \
         prompt_snapshot, target, permission_profile, due_at, status) \
         VALUES ('tsr_1', 'ts_1', 't', '日报', 'p', 'origin_thread', 'read-only', 5, 'queued')",
        [],
    )
    .unwrap();
    migrate_v64_to_v65(&conn).unwrap();
    migrate_v64_to_v65(&conn).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_THREAD_SCHEDULE
    );
    assert_eq!(count(&conn, TABLE_THREAD_SCHEDULE), 1);
    assert_eq!(count(&conn, TABLE_THREAD_SCHEDULE_RUN), 1);
    let defaults: (i64, i64, i64, i64) = conn
        .query_row(
            "SELECT s.jitter_ms, s.run_count, r.delayed, r.unread FROM thread_schedule s \
             JOIN thread_schedule_run r ON r.schedule_id = s.id",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(defaults, (0, 0, 0, 1));
}

#[test]
fn slot_index_rejects_a_duplicate_run_for_the_same_due_time() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let insert = "INSERT INTO thread_schedule_run (id, schedule_id, source_thread_id, \
         title_snapshot, prompt_snapshot, target, permission_profile, due_at, status) \
         VALUES (?1, 'ts_1', 't', 'x', 'p', 'origin_thread', 'read-only', 5, 'queued')";
    conn.execute(insert, ["tsr_a"]).unwrap();
    assert!(conn.execute(insert, ["tsr_b"]).is_err());
}

#[test]
fn schema_contract_passes_after_migration_and_fails_when_index_missing() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    verify_schema(&conn).unwrap();
    conn.execute_batch(&format!("DROP INDEX {INDEX_THREAD_SCHEDULE_RUN_QUEUE};"))
        .unwrap();
    assert!(verify_schema(&conn).is_err());
}
