//! 功力包的版本号：v67 → v68 迁移、「最高一步」守护、从上一版升级时原有数据保留、
//! 迁移重复执行幂等。上一版是 v67 插件发起 Agent 审计表。

use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::plugin_agent_run_schema::SCHEMA_VERSION_PLUGIN_AGENT_RUN;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use tempfile::tempdir;

/// 本迁移的上一版：v67 插件发起 Agent 审计表。
const PREVIOUS_VERSION: u32 = SCHEMA_VERSION_PLUGIN_AGENT_RUN;
const THREAD_ID: &str = "keep-me";
const THREAD_TITLE: &str = "旧对话";
const INSERT_THREAD: &str = "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden) \
     VALUES (?1, ?2, '{}', 42, 0)";
const INSERT_AUDIT: &str = "INSERT INTO plugin_agent_run (run_id, plugin_id, surface_kind, \
     outcome, created_at) VALUES ('run-keep', 'com.example.a', 'workspace', 'accepted', 1)";
const INSERT_PACK: &str = "INSERT INTO power_pack (pack_id, name, source, created_at, updated_at) \
     VALUES ('pack-keep', '写周报', 'user', 1, 1)";

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    let tables: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [table],
            |row| row.get(0),
        )
        .unwrap();
    tables == 1
}

/// 本迁移是 user.db 的最高一步：新增迁移时把这条守护挪到新表的测试里。
#[test]
fn power_pack_is_the_latest_user_schema_step() {
    assert_eq!(SCHEMA_VERSION_POWER_PACK, USER_SCHEMA_VERSION);
    assert_eq!(SCHEMA_VERSION_POWER_PACK, PREVIOUS_VERSION + 1);
}

#[test]
fn opening_a_v67_database_upgrades_and_keeps_existing_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(INSERT_THREAD, [THREAD_ID, THREAD_TITLE])
        .unwrap();
    conn.execute(INSERT_AUDIT, []).unwrap();
    conn.execute_batch(&format!(
        "DROP TABLE {TABLE_POWER_PACK_MEMBER}; DROP TABLE {TABLE_POWER_PACK};"
    ))
    .unwrap();
    write_schema_version(&conn, PREVIOUS_VERSION).unwrap();
    let threads_before = count(&conn, "thread");
    drop(conn);

    let reopened = open_user_db(dir.path()).unwrap();
    assert_eq!(
        read_schema_version(&reopened).unwrap(),
        SCHEMA_VERSION_POWER_PACK
    );
    assert!(table_exists(&reopened, TABLE_POWER_PACK));
    assert!(table_exists(&reopened, TABLE_POWER_PACK_MEMBER));
    assert_eq!(count(&reopened, "thread"), threads_before);
    assert_eq!(count(&reopened, "plugin_agent_run"), 1);
    let title: String = reopened
        .query_row(
            "SELECT title FROM thread WHERE id = ?1",
            [THREAD_ID],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(title, THREAD_TITLE);
    verify_schema(&reopened).unwrap();
}

/// 连续跑两次不报错、已有的包不变（迁移只做加法）。
#[test]
fn migration_runs_twice_and_keeps_packs() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(INSERT_PACK, []).unwrap();
    migrate_v67_to_v68(&conn).unwrap();
    migrate_v67_to_v68(&conn).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_POWER_PACK
    );
    assert_eq!(count(&conn, TABLE_POWER_PACK), 1);
    verify_schema(&conn).unwrap();
}

/// 当前版本的新库开库即有两张表，不需要等第一次写入再建。
#[test]
fn a_fresh_database_has_the_tables() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(table_exists(&conn, TABLE_POWER_PACK));
    assert!(table_exists(&conn, TABLE_POWER_PACK_MEMBER));
}
