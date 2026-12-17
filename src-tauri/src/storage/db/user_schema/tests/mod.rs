use super::*;
use crate::storage::db::migration::read_schema_version;
use chrono::Utc;
use tempfile::tempdir;

mod bootstrap;
mod concurrent_open;
mod contract;
mod downgrade;
mod fresh_wal;
mod legacy_steps;
mod partial_columns;
mod v15_heal;
mod v15_resume;
mod workspace;

pub(super) fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
        params![table],
        |row| row.get::<_, i64>(0).map(|n| n > 0),
    )
    .unwrap_or(false)
}

pub(super) fn index_exists(conn: &Connection, index: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='index' AND name=?1",
        [index],
        |row| row.get(0),
    )
    .unwrap()
}

pub(super) fn assert_columns(conn: &Connection, table: &str, expected: &[&str]) {
    let mut statement = conn
        .prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap();
    let mut actual = statement
        .query_map([table], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    actual.sort();
    let mut expected = expected
        .iter()
        .map(|column| (*column).to_string())
        .collect::<Vec<_>>();
    expected.sort();
    assert_eq!(actual, expected, "{table} 列契约漂移");
}

pub(super) fn assert_required_columns(conn: &Connection, table: &str, expected: &[&str]) {
    let mut statement = conn
        .prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap();
    let actual = statement
        .query_map([table], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    for column in expected {
        assert!(
            actual.iter().any(|candidate| candidate == column),
            "{table} 缺少共享契约列 {column}"
        );
    }
}

pub(super) fn mk_row(uuid: &str, dir: &std::path::Path) -> WorkspaceRow {
    let now = Utc::now().to_rfc3339();
    WorkspaceRow {
        uuid: uuid.to_string(),
        path: dir.join(uuid),
        name: uuid.to_string(),
        created_at: now.clone(),
        last_opened_at: now,
        is_pinned: false,
        kind: crate::storage::db::constants::WORKSPACE_KIND_LOCAL.to_string(),
        ssh_profile_id: None,
        sort_order: None,
        archived_at: None,
    }
}
