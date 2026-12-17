//! v14→v15 中途被打断（0.4.4 非事务实现）留下 `output_v1_unused` 残表后的自愈：
//! ①②③④ 四种残留形状都能打开、迁到最新版本，旧行一条不少；以及步骤中途失败整步回滚。

use super::*;
use crate::storage::db::agent_output_schema::{
    interrupt_v14_to_v15_after, TABLE_OUTPUT_V15_STAGING,
};
use crate::storage::db::constants::USER_DB_FILE;

/// 残表所在的 schema 版本。
pub(super) const V14: u32 = 14;
/// v15 把旧行的 `id` 加上这个前缀作为幂等键（见 `MIGRATE_V14_TO_V15`）。
pub(super) const LEGACY_IDEMPOTENCY_PREFIX: &str = "legacy-db:";
/// 修复时给 `id` 为 NULL 的坏行补上的主键。
const REPAIRED_ID: &str = "legacy-repaired";
/// v15 新表才有的列。
const OUTPUT_V15_COLUMN: &str = "idempotency_key";
/// v15 给旧行写入的 `source`。
const LEGACY_IMPORT_SOURCE: &str = "import";
const LEGACY_OUTPUT_KIND: &str = "file";
const FIXTURE_WORKSPACE: &str = "ws-heal";
/// [`interrupt_v14_to_v15_after`] 的断点：RENAME 之后 / CREATE 新表之后 / INSERT…SELECT 之后。
pub(super) const AFTER_RENAME: usize = 1;
pub(super) const AFTER_CREATE: usize = 2;
pub(super) const AFTER_COPY: usize = 3;
const OUTPUT_INDEXES: [&str; 3] = [
    "idx_output_created_cursor",
    "idx_output_thread_created",
    "idx_output_workspace_created",
];

pub(super) struct LegacyOutput {
    pub id: &'static str,
    pub workspace_uuid: Option<&'static str>,
    pub thread_id: &'static str,
    pub rel_path: &'static str,
    pub created_at: &'static str,
    /// v15 换算后的 `created_at`（数字串原样转整数，日期串转 unix 秒）。
    pub created_at_epoch: i64,
}

pub(super) const LEGACY_OUTPUTS: &[LegacyOutput] = &[
    LegacyOutput {
        id: "legacy-a",
        workspace_uuid: Some(FIXTURE_WORKSPACE),
        thread_id: "thread-1",
        rel_path: "out/a.txt",
        created_at: "42",
        created_at_epoch: 42,
    },
    LegacyOutput {
        id: "legacy-b",
        workspace_uuid: None,
        thread_id: "thread-1",
        rel_path: "out/b.md",
        created_at: "2025-01-02T03:04:05",
        created_at_epoch: 1_735_787_045,
    },
    LegacyOutput {
        id: "legacy-c",
        workspace_uuid: None,
        thread_id: "thread-2",
        rel_path: "out/c.png",
        created_at: "7",
        created_at_epoch: 7,
    },
];

/// 用真实迁移链前缀建一个 v14 `user.db`，写入给定的旧 `output` 行。
pub(super) fn v14_user_root(rows: &[LegacyOutput]) -> tempfile::TempDir {
    let root = tempdir().unwrap();
    let conn = Connection::open(db_path(root.path())).unwrap();
    migrate_user_db(&conn, 0, V14).unwrap();
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
         VALUES (?1, ?2, ?1, '1', '1')",
        params![FIXTURE_WORKSPACE, root.path().to_string_lossy()],
    )
    .unwrap();
    for row in rows {
        insert_legacy_output(&conn, Some(row.id), row);
    }
    root
}

pub(super) fn insert_legacy_output(conn: &Connection, id: Option<&str>, row: &LegacyOutput) {
    conn.execute(
        "INSERT INTO output (id, workspace_uuid, thread_id, rel_path, kind, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            id,
            row.workspace_uuid,
            row.thread_id,
            row.rel_path,
            LEGACY_OUTPUT_KIND,
            row.created_at
        ],
    )
    .unwrap();
}

pub(super) fn db_path(user_root: &Path) -> PathBuf {
    user_root.join(USER_DB_FILE)
}

pub(super) fn row_count(conn: &Connection, table: &str) -> usize {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

/// 模拟 0.4.4 在第 `statements` 条语句之后被打断：库停在 v14 并留下残表。
fn interrupted_v14(rows: &[LegacyOutput], statements: usize) -> tempfile::TempDir {
    let root = v14_user_root(rows);
    let conn = Connection::open(db_path(root.path())).unwrap();
    interrupt_v14_to_v15_after(&conn, statements);
    assert_eq!(read_schema_version(&conn).unwrap(), V14);
    assert!(table_exists(&conn, TABLE_OUTPUT_V15_STAGING));
    root
}

/// 迁移到最新版本、残表已消失，`output` 共 `expected_total` 行，且每条旧行逐列换算正确。
pub(super) fn assert_migrated(conn: &Connection, rows: &[LegacyOutput], expected_total: usize) {
    assert_eq!(read_schema_version(conn).unwrap(), USER_SCHEMA_VERSION);
    assert!(!table_exists(conn, TABLE_OUTPUT_V15_STAGING));
    assert_eq!(
        row_count(conn, "output"),
        expected_total,
        "output row count"
    );
    for index in OUTPUT_INDEXES {
        assert!(index_exists(conn, index), "missing index {index}");
    }
    for row in rows {
        let actual: (String, Option<String>, String, String, String, i64, String) = conn
            .query_row(
                "SELECT idempotency_key, workspace_uuid, thread_id, file_name, stored_path,
                        created_at, source
                 FROM output WHERE id = ?1",
                [row.id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .unwrap_or_else(|error| panic!("legacy row {} lost: {error}", row.id));
        let expected = (
            format!("{LEGACY_IDEMPOTENCY_PREFIX}{}", row.id),
            row.workspace_uuid.map(str::to_owned),
            row.thread_id.to_owned(),
            row.rel_path.to_owned(),
            row.rel_path.to_owned(),
            row.created_at_epoch,
            LEGACY_IMPORT_SOURCE.to_owned(),
        );
        assert_eq!(actual, expected, "legacy row {}", row.id);
    }
}

#[test]
fn v15_heal_case1_staging_only_is_renamed_back() {
    let root = interrupted_v14(LEGACY_OUTPUTS, AFTER_RENAME);
    {
        let raw = Connection::open(db_path(root.path())).unwrap();
        assert!(!table_exists(&raw, "output"));
    }
    let conn = open_user_db(root.path()).unwrap();
    assert_migrated(&conn, LEGACY_OUTPUTS, LEGACY_OUTPUTS.len());
}

#[test]
fn v15_heal_case2_empty_rebuilt_output_is_replaced_by_staging() {
    let root = interrupted_v14(LEGACY_OUTPUTS, AFTER_CREATE);
    {
        let raw = Connection::open(db_path(root.path())).unwrap();
        assert_eq!(row_count(&raw, "output"), 0);
        assert_eq!(
            row_count(&raw, TABLE_OUTPUT_V15_STAGING),
            LEGACY_OUTPUTS.len()
        );
    }
    let conn = open_user_db(root.path()).unwrap();
    assert_migrated(&conn, LEGACY_OUTPUTS, LEGACY_OUTPUTS.len());
}

#[test]
fn v15_heal_case3_both_tables_with_rows_are_merged_without_loss() {
    const FRESH_ID: &str = "fresh-row";
    let root = interrupted_v14(LEGACY_OUTPUTS, AFTER_COPY);
    {
        // 新表只拷到一部分，另有一条新表独有的行：合并后两边的行都要在。
        let raw = Connection::open(db_path(root.path())).unwrap();
        raw.execute("DELETE FROM output WHERE id = ?1", [LEGACY_OUTPUTS[0].id])
            .unwrap();
        raw.execute(
            "INSERT INTO output (id, idempotency_key, thread_id, file_name, stored_path,
                                 file_size, source, created_at)
             VALUES (?1, ?1, 'thread-new', 'n.txt', 'n.txt', 5, 'agent', 99)",
            [FRESH_ID],
        )
        .unwrap();
        assert_eq!(row_count(&raw, "output"), LEGACY_OUTPUTS.len());
    }
    let conn = open_user_db(root.path()).unwrap();
    assert_migrated(&conn, LEGACY_OUTPUTS, LEGACY_OUTPUTS.len() + 1);
    let fresh: (String, i64) = conn
        .query_row(
            "SELECT file_name, file_size FROM output WHERE id = ?1",
            [FRESH_ID],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(fresh, ("n.txt".to_owned(), 5));
}

#[test]
fn v15_heal_case4_empty_staging_is_dropped() {
    // 断点 1：残表为空、`output` 不存在；断点 2 / 3：残表为空、v15 新表已建好（也为空）。
    for statements in [AFTER_RENAME, AFTER_CREATE, AFTER_COPY] {
        let root = interrupted_v14(&[], statements);
        let conn = open_user_db(root.path())
            .unwrap_or_else(|error| panic!("breakpoint {statements}: {error}"));
        assert_migrated(&conn, &[], 0);
    }
}

#[test]
fn v15_heal_refuses_to_merge_into_legacy_shaped_output_and_keeps_both_tables() {
    let root = interrupted_v14(LEGACY_OUTPUTS, AFTER_RENAME);
    let path = db_path(root.path());
    {
        let raw = Connection::open(&path).unwrap();
        raw.execute_batch(&format!(
            "CREATE TABLE output AS SELECT * FROM {TABLE_OUTPUT_V15_STAGING};"
        ))
        .unwrap();
    }
    let error = open_user_db(root.path()).expect_err("legacy-shaped output must not be merged");
    assert!(error.to_string().contains("repair refused"), "{error}");
    let raw = Connection::open(&path).unwrap();
    assert_eq!(read_schema_version(&raw).unwrap(), V14);
    assert_eq!(row_count(&raw, "output"), LEGACY_OUTPUTS.len());
    assert_eq!(
        row_count(&raw, TABLE_OUTPUT_V15_STAGING),
        LEGACY_OUTPUTS.len()
    );
}

fn output_has_column(conn: &Connection, column: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('output') WHERE name = ?1",
        [column],
        |row| row.get(0),
    )
    .unwrap()
}

/// 旧表 `id TEXT PRIMARY KEY` 允许 NULL，v15 的 `'legacy-db:' || id` 因此为 NULL、撞上新表的
/// NOT NULL：INSERT…SELECT 在 RENAME + CREATE 之后失败。整步必须回滚到完好的 v14（0.4.4 在这里
/// 会留下残表），修好坏行后再开库能迁移成功。
#[test]
fn v15_failure_mid_step_rolls_back_to_intact_v14_and_retries_after_repair() {
    let bad_row = LegacyOutput {
        id: REPAIRED_ID,
        workspace_uuid: None,
        thread_id: "thread-bad",
        rel_path: "out/bad.txt",
        created_at: "11",
        created_at_epoch: 11,
    };
    let root = v14_user_root(LEGACY_OUTPUTS);
    let path = db_path(root.path());
    insert_legacy_output(&Connection::open(&path).unwrap(), None, &bad_row);

    let error = open_user_db(root.path()).expect_err("NULL legacy id must fail v15");
    assert!(error.to_string().contains("NOT NULL"), "{error}");
    {
        let raw = Connection::open(&path).unwrap();
        assert_eq!(read_schema_version(&raw).unwrap(), V14);
        assert!(!table_exists(&raw, TABLE_OUTPUT_V15_STAGING));
        assert!(output_has_column(&raw, "rel_path"), "legacy shape kept");
        assert!(!output_has_column(&raw, OUTPUT_V15_COLUMN));
        assert_eq!(row_count(&raw, "output"), LEGACY_OUTPUTS.len() + 1);
        raw.execute("UPDATE output SET id = ?1 WHERE id IS NULL", [REPAIRED_ID])
            .unwrap();
    }

    let conn = open_user_db(root.path()).expect("repaired v14 must migrate");
    let total = LEGACY_OUTPUTS.len() + 1;
    assert_migrated(&conn, LEGACY_OUTPUTS, total);
    assert_migrated(&conn, std::slice::from_ref(&bad_row), total);
}
