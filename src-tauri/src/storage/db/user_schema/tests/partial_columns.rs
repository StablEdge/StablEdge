//! 纯 ALTER ADD COLUMN 步骤（v3 / v5 / v6 / v9 / v12 / v22）在 0.4.4 非事务实现下于任意一条语句
//! 之后被打断（已加上前几列，或全部加完却没写上版本号）：重开后一次迁到最新版本；该步结束时与
//! 最新版本时的 schema 都与没被打断的升级逐字一致（列齐全、定义不变），夹具行不丢。

use super::v15_heal::{db_path, row_count};
use super::*;
use crate::storage::db::migration::{execute_statement_prefix, split_sql_statements};
use crate::storage::db::plugin_schema::MIGRATE_V21_TO_V22;
use crate::storage::db::user_schema::sql::{
    MIGRATE_V11_TO_V12, MIGRATE_V2_TO_V3, MIGRATE_V4_TO_V5, MIGRATE_V5_TO_V6, MIGRATE_V8_TO_V9,
};

const STEP_DB_FILE: &str = "step.db";
const FIXTURE_WORKSPACE: &str =
    "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
     VALUES ('ws-partial', 'ws-partial', 'ws-partial', '1', '1')";
const FIXTURE_THREAD: &str = "INSERT INTO thread (id, title, meta_json, updated_at)
     VALUES ('thread-partial', 'partial', '{}', '1')";
const FIXTURE_CLI: &str = "INSERT INTO cli_registry (name) VALUES ('cli-partial')";
const FIXTURE_PLUGIN: &str = "INSERT INTO plugin_registry (
         plugin_id, version, source, status, manifest_json, package_hash, signature,
         installed_at, updated_at)
     VALUES ('plugin-partial', '1.0.0', 'local', 'installed', '{}', 'hash', 'sig', 1, 1)";

/// 一个纯加列步骤：迁到 `version` 的 SQL、加列的表，以及在该表上写一条夹具行的 SQL。
struct ColumnStep {
    version: u32,
    sql: &'static str,
    table: &'static str,
    fixture: &'static str,
}

impl ColumnStep {
    fn previous_version(&self) -> u32 {
        self.version - 1
    }
}

type SchemaRow = (String, String, String, Option<String>);

fn schema(conn: &Connection) -> Vec<SchemaRow> {
    let mut statement = conn
        .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
        .unwrap();
    statement
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap()
}

fn columns(conn: &Connection, table: &str) -> Vec<String> {
    let mut statement = conn
        .prepare("SELECT name FROM pragma_table_info(?1) ORDER BY cid")
        .unwrap();
    statement
        .query_map([table], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap()
}

/// 表还在时的行数；后续版本删掉的表（如 v18 删的 `cli_registry`）返回 `None`。
fn surviving_rows(conn: &Connection, table: &str) -> Option<usize> {
    table_exists(conn, table).then(|| row_count(conn, table))
}

/// 在 `path` 建一个停在该步前一版本的库、写夹具行，再按 0.4.4 逐句 autocommit 执行该步 SQL 的
/// 前 `applied` 条（0 = 没被打断的库）。
fn interrupted_before_step(path: &Path, step: &ColumnStep, applied: usize) -> Connection {
    let conn = Connection::open(path).unwrap();
    migrate_user_db(&conn, 0, step.previous_version()).unwrap();
    conn.execute_batch(step.fixture).unwrap();
    execute_statement_prefix(&conn, step.sql, applied).unwrap();
    assert_eq!(read_schema_version(&conn).unwrap(), step.previous_version());
    conn
}

fn assert_every_prefix_resumes(step: &ColumnStep) {
    let step_reference_root = tempdir().unwrap();
    let step_reference =
        interrupted_before_step(&step_reference_root.path().join(STEP_DB_FILE), step, 0);
    migrate_user_db(&step_reference, step.previous_version(), step.version).unwrap();
    let final_reference_root = tempdir().unwrap();
    drop(interrupted_before_step(
        &db_path(final_reference_root.path()),
        step,
        0,
    ));
    let final_reference = open_user_db(final_reference_root.path()).unwrap();

    for applied in 1..=split_sql_statements(step.sql).len() {
        let context = format!("v{} prefix {applied}", step.version);
        let step_root = tempdir().unwrap();
        let conn = interrupted_before_step(&step_root.path().join(STEP_DB_FILE), step, applied);
        migrate_user_db(&conn, step.previous_version(), step.version)
            .unwrap_or_else(|error| panic!("{context}: {error}"));
        assert_eq!(
            read_schema_version(&conn).unwrap(),
            step.version,
            "{context}"
        );
        assert_eq!(schema(&conn), schema(&step_reference), "{context}");
        assert_eq!(
            columns(&conn, step.table),
            columns(&step_reference, step.table),
            "{context}"
        );
        assert_eq!(
            row_count(&conn, step.table),
            1,
            "{context}: fixture row lost"
        );

        let root = tempdir().unwrap();
        drop(interrupted_before_step(
            &db_path(root.path()),
            step,
            applied,
        ));
        let conn = open_user_db(root.path()).unwrap_or_else(|error| panic!("{context}: {error}"));
        assert_eq!(
            read_schema_version(&conn).unwrap(),
            USER_SCHEMA_VERSION,
            "{context}"
        );
        assert_eq!(schema(&conn), schema(&final_reference), "{context}");
        assert_eq!(
            surviving_rows(&conn, step.table),
            surviving_rows(&final_reference, step.table),
            "{context}: fixture row lost"
        );
    }
}

#[test]
fn v3_workspace_is_pinned_resumes_after_every_prefix() {
    assert_every_prefix_resumes(&ColumnStep {
        version: 3,
        sql: MIGRATE_V2_TO_V3,
        table: "workspace",
        fixture: FIXTURE_WORKSPACE,
    });
}

#[test]
fn v5_thread_columns_resume_after_every_prefix() {
    assert_every_prefix_resumes(&ColumnStep {
        version: 5,
        sql: MIGRATE_V4_TO_V5,
        table: "thread",
        fixture: FIXTURE_THREAD,
    });
}

#[test]
fn v6_thread_is_hidden_resumes_after_every_prefix() {
    assert_every_prefix_resumes(&ColumnStep {
        version: 6,
        sql: MIGRATE_V5_TO_V6,
        table: "thread",
        fixture: FIXTURE_THREAD,
    });
}

#[test]
fn v9_workspace_kind_columns_resume_after_every_prefix() {
    assert_every_prefix_resumes(&ColumnStep {
        version: 9,
        sql: MIGRATE_V8_TO_V9,
        table: "workspace",
        fixture: FIXTURE_WORKSPACE,
    });
}

#[test]
fn v12_cli_auth_columns_resume_after_every_prefix() {
    assert_every_prefix_resumes(&ColumnStep {
        version: 12,
        sql: MIGRATE_V11_TO_V12,
        table: "cli_registry",
        fixture: FIXTURE_CLI,
    });
}

#[test]
fn v22_plugin_trust_columns_resume_after_every_prefix() {
    assert_every_prefix_resumes(&ColumnStep {
        version: 22,
        sql: MIGRATE_V21_TO_V22,
        table: "plugin_registry",
        fixture: FIXTURE_PLUGIN,
    });
}
