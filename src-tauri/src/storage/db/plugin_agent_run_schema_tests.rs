//! `plugin_agent_run` 的表结构：建表幂等且不动已有行、列与索引齐全、开库契约缺索引即失败。
//! 版本号相关（迁移步、「最高一步」守护、从上一版升级）在 `plugin_agent_run_version_tests.rs`。

use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

const INSERT_SQL: &str = "INSERT INTO plugin_agent_run (run_id, plugin_id, surface_kind, \
     outcome, created_at) VALUES ('run-1', 'com.example.a', 'workspace', 'accepted', 1)";
const COUNT_SQL: &str = "SELECT COUNT(*) FROM plugin_agent_run";
const DEFAULT_SQL: &str = "SELECT has_capture FROM plugin_agent_run WHERE run_id = 'run-1'";

fn columns(conn: &Connection) -> Vec<String> {
    conn.prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([TABLE_PLUGIN_AGENT_RUN], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn fresh() -> (tempfile::TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    create_tables(&conn).unwrap();
    (dir, conn)
}

#[test]
fn create_tables_is_idempotent_and_keeps_rows() {
    let (_dir, conn) = fresh();
    conn.execute(INSERT_SQL, []).unwrap();
    create_tables(&conn).unwrap();
    let rows: i64 = conn.query_row(COUNT_SQL, [], |row| row.get(0)).unwrap();
    assert_eq!(rows, 1);
    let has_capture: bool = conn.query_row(DEFAULT_SQL, [], |row| row.get(0)).unwrap();
    assert!(!has_capture, "has_capture defaults to false");
    assert_eq!(columns(&conn), PLUGIN_AGENT_RUN_COLUMNS);
}

#[test]
fn schema_contract_passes_and_fails_when_index_missing() {
    let (_dir, conn) = fresh();
    verify_schema(&conn).unwrap();
    conn.execute_batch(&format!("DROP INDEX {IDX_PLUGIN_AGENT_RUN_CREATED};"))
        .unwrap();
    assert!(verify_schema(&conn).is_err());
}

#[test]
fn run_id_is_the_primary_key() {
    let (_dir, conn) = fresh();
    conn.execute(INSERT_SQL, []).unwrap();
    assert!(conn.execute(INSERT_SQL, []).is_err());
}
