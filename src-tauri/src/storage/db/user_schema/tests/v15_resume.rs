//! v14→v15 在 0.4.4 非事务实现下于任意一条语句之后被打断（含 DROP 残表之后、写版本号之前的
//! 「首次重启」），以及「形态 B」（整批跑完却没写上版本号，下次启动重跑时把 v15 新表改名成了
//! 残表）：重开后都能一次迁到最新版本、旧行一条不少；无法无损合并时报 refused、两表原样保留。

use super::v15_heal::{
    assert_migrated, db_path, row_count, v14_user_root, LegacyOutput, AFTER_CREATE, AFTER_RENAME,
    LEGACY_OUTPUTS, V14,
};
use super::*;
use crate::storage::db::agent_output_schema::{
    interrupt_v14_to_v15_after, MIGRATE_V14_TO_V15, TABLE_OUTPUT_V15_STAGING,
};
use crate::storage::db::migration::split_sql_statements;

/// 拒绝修复时错误 detail 里的固定文案（经 `load_strict` 包成 `STORAGE_SCHEMA_UNREADABLE`）。
const REPAIR_REFUSED: &str = "v15 output repair refused";
const NO_LEGACY_OUTPUTS: &[LegacyOutput] = &[];

fn v14_to_v15_statement_count() -> usize {
    split_sql_statements(MIGRATE_V14_TO_V15).len()
}

/// 模拟形态 B：v15 整批已执行完（库仍是 v14），再按 0.4.4 重跑前 `rerun_statements` 条。
fn shape_b_v14(rows: &[LegacyOutput], rerun_statements: usize) -> tempfile::TempDir {
    let root = v14_user_root(rows);
    let raw = Connection::open(db_path(root.path())).unwrap();
    interrupt_v14_to_v15_after(&raw, v14_to_v15_statement_count());
    interrupt_v14_to_v15_after(&raw, rerun_statements);
    assert_eq!(read_schema_version(&raw).unwrap(), V14);
    assert_eq!(row_count(&raw, TABLE_OUTPUT_V15_STAGING), rows.len());
    root
}

#[test]
fn v15_resumes_after_every_statement_prefix_with_and_without_legacy_rows() {
    for rows in [LEGACY_OUTPUTS, NO_LEGACY_OUTPUTS] {
        for statements in 1..=v14_to_v15_statement_count() {
            let root = v14_user_root(rows);
            {
                let raw = Connection::open(db_path(root.path())).unwrap();
                interrupt_v14_to_v15_after(&raw, statements);
                assert_eq!(read_schema_version(&raw).unwrap(), V14);
            }
            let conn = open_user_db(root.path()).unwrap_or_else(|error| {
                panic!("{} legacy rows, prefix {statements}: {error}", rows.len())
            });
            assert_migrated(&conn, rows, rows.len());
        }
    }
}

#[test]
fn v15_shape_b_rebuilt_staging_with_empty_output_is_renamed_back() {
    let root = shape_b_v14(LEGACY_OUTPUTS, AFTER_CREATE);
    {
        let raw = Connection::open(db_path(root.path())).unwrap();
        assert_eq!(row_count(&raw, "output"), 0);
    }
    let conn = open_user_db(root.path()).unwrap();
    assert_migrated(&conn, LEGACY_OUTPUTS, LEGACY_OUTPUTS.len());
}

#[test]
fn v15_shape_b_rebuilt_staging_without_output_is_renamed_back() {
    let root = shape_b_v14(LEGACY_OUTPUTS, AFTER_RENAME);
    {
        let raw = Connection::open(db_path(root.path())).unwrap();
        assert!(!table_exists(&raw, "output"));
    }
    let conn = open_user_db(root.path()).unwrap();
    assert_migrated(&conn, LEGACY_OUTPUTS, LEGACY_OUTPUTS.len());
}

/// 残表已是 v15 新表、`output` 里又有数据：两边都可能是唯一副本，不猜，报 refused 整步回滚。
#[test]
fn v15_refuses_rebuilt_staging_when_output_holds_rows_and_keeps_both_tables() {
    let root = shape_b_v14(LEGACY_OUTPUTS, AFTER_CREATE);
    let path = db_path(root.path());
    {
        let raw = Connection::open(&path).unwrap();
        raw.execute(
            "INSERT INTO output (id, idempotency_key, thread_id, file_name, stored_path,
                                 file_size, source, created_at)
             VALUES ('fresh-row', 'fresh-row', 'thread-new', 'n.txt', 'n.txt', 5, 'agent', 99)",
            [],
        )
        .unwrap();
    }
    let error = open_user_db(root.path()).expect_err("rebuilt staging must not be merged");
    assert!(error.to_string().contains(REPAIR_REFUSED), "{error}");
    let raw = Connection::open(&path).unwrap();
    assert_eq!(read_schema_version(&raw).unwrap(), V14);
    assert_eq!(row_count(&raw, "output"), 1);
    assert_eq!(
        row_count(&raw, TABLE_OUTPUT_V15_STAGING),
        LEGACY_OUTPUTS.len()
    );
}
