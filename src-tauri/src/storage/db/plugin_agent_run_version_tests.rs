//! `plugin_agent_run` 的版本号：v66 → v67 迁移、版本次序、从上一版升级时原有数据保留、
//! 迁移重复执行幂等。上一版是 v66 密钥变量分组（Q-84）；「最高一步」守护已挪到 v68 功力包
//! （`power_pack_version_tests.rs`）。

use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::secret_env_group_schema::SCHEMA_VERSION_SECRET_ENV_GROUP;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use tempfile::tempdir;

/// 本迁移的上一版：v66 密钥变量分组。
const PREVIOUS_VERSION: u32 = SCHEMA_VERSION_SECRET_ENV_GROUP;
const THREAD_ID: &str = "keep-me";
const RUN_ID: &str = "run-keep";
const THREAD_TITLE: &str = "旧对话";
const INSERT_THREAD: &str = "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden) \
     VALUES (?1, ?2, '{}', 42, 0)";
const INSERT_RUN: &str = "INSERT INTO plugin_agent_run (run_id, plugin_id, surface_kind, \
     outcome, created_at) VALUES (?1, 'com.example.a', 'workspace', 'accepted', 1)";

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn table_exists(conn: &Connection) -> bool {
    let tables: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [TABLE_PLUGIN_AGENT_RUN],
            |row| row.get(0),
        )
        .unwrap();
    tables == 1
}

// 已不是最高一步（后面还有 v68 功力包）；常量比较放到编译期，写法同 secret_env_group_schema_tests.rs。
const _: () = assert!(SCHEMA_VERSION_PLUGIN_AGENT_RUN < USER_SCHEMA_VERSION);

/// 本迁移紧跟 v66。
#[test]
fn plugin_agent_run_follows_secret_env_group() {
    assert_eq!(SCHEMA_VERSION_PLUGIN_AGENT_RUN, PREVIOUS_VERSION + 1);
}

#[test]
fn opening_a_v66_database_upgrades_and_keeps_existing_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(INSERT_THREAD, [THREAD_ID, THREAD_TITLE])
        .unwrap();
    conn.execute_batch(&format!("DROP TABLE {TABLE_PLUGIN_AGENT_RUN};"))
        .unwrap();
    write_schema_version(&conn, PREVIOUS_VERSION).unwrap();
    let threads_before = count(&conn, "thread");
    drop(conn);

    let reopened = open_user_db(dir.path()).unwrap();
    // 开库会一路升到当前最高版本（v68），不止停在本迁移。
    assert_eq!(read_schema_version(&reopened).unwrap(), USER_SCHEMA_VERSION);
    assert!(table_exists(&reopened));
    assert_eq!(count(&reopened, "thread"), threads_before);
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

/// 连续跑两次不报错、已有审计行不变（迁移只做加法）。
#[test]
fn migration_runs_twice_and_keeps_audit_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(INSERT_RUN, [RUN_ID]).unwrap();
    migrate_v66_to_v67(&conn).unwrap();
    migrate_v66_to_v67(&conn).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_PLUGIN_AGENT_RUN
    );
    assert_eq!(count(&conn, TABLE_PLUGIN_AGENT_RUN), 1);
    verify_schema(&conn).unwrap();
}

/// 当前版本的新库开库即有这张表，不需要等第一次写入再建。
#[test]
fn a_fresh_database_has_the_table() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(table_exists(&conn));
}
