//! 功力包的表结构：建表幂等且不动已有行、列与索引齐全、开库契约缺索引即失败、主键约束。
//! 版本号相关（迁移步、「最高一步」守护、从上一版升级）在 `power_pack_version_tests.rs`。

use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

const INSERT_PACK: &str = "INSERT INTO power_pack (pack_id, name, source, created_at, updated_at) \
     VALUES ('pack-1', '写周报', 'user', 1, 1)";
const INSERT_MEMBER: &str = "INSERT INTO power_pack_member (pack_id, member_kind, member_ref, \
     position) VALUES ('pack-1', 'skill', 'docx', 0)";
const COUNT_SQL: &str = "SELECT COUNT(*) FROM power_pack";
const DEFAULTS_SQL: &str =
    "SELECT version, is_private, pinned, description FROM power_pack WHERE pack_id = 'pack-1'";

fn columns(conn: &Connection, table: &str) -> Vec<String> {
    conn.prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([table], |row| row.get(0))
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
    conn.execute(INSERT_PACK, []).unwrap();
    create_tables(&conn).unwrap();
    let rows: i64 = conn.query_row(COUNT_SQL, [], |row| row.get(0)).unwrap();
    assert_eq!(rows, 1);
    let (version, private, pinned, description): (i64, bool, bool, String) = conn
        .query_row(DEFAULTS_SQL, [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap();
    assert_eq!(version, 1);
    assert!(!private && !pinned && description.is_empty());
    assert_eq!(columns(&conn, TABLE_POWER_PACK), POWER_PACK_COLUMNS);
    assert_eq!(
        columns(&conn, TABLE_POWER_PACK_MEMBER),
        POWER_PACK_MEMBER_COLUMNS
    );
}

#[test]
fn schema_contract_passes_and_fails_when_index_missing() {
    let (_dir, conn) = fresh();
    verify_schema(&conn).unwrap();
    conn.execute_batch(&format!("DROP INDEX {IDX_POWER_PACK_MEMBER_PACK};"))
        .unwrap();
    assert!(verify_schema(&conn).is_err());
}

#[test]
fn pack_id_and_member_identity_are_primary_keys() {
    let (_dir, conn) = fresh();
    conn.execute(INSERT_PACK, []).unwrap();
    assert!(conn.execute(INSERT_PACK, []).is_err());
    conn.execute(INSERT_MEMBER, []).unwrap();
    assert!(conn.execute(INSERT_MEMBER, []).is_err());
}
