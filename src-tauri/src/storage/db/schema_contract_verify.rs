//! 开库契约校验的通用部分：缺表 / 缺列 / 缺索引都 fail-fast，错误带 `USER_DB_SCHEMA_MISMATCH`。
//! `user_schema_contract` 的整库清单与就近维护契约的表（如 `thread_schedule`）共用这一份口径。

use rusqlite::Connection;

const MASTER_EXISTS_SQL: &str = "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type=?1 AND name=?2";
const COLUMN_EXISTS_SQL: &str = "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name=?2";

/// 校验一组表（含列）与索引都存在。
pub(super) fn verify_contracts(
    conn: &Connection,
    tables: &[(&str, &[&str])],
    indexes: &[&str],
) -> rusqlite::Result<()> {
    for (table, expected_columns) in tables {
        if !sqlite_exists(conn, MASTER_EXISTS_SQL, ["table", *table])? {
            return Err(schema_mismatch(format!("missing table {table}")));
        }
        for column in *expected_columns {
            if !sqlite_exists(conn, COLUMN_EXISTS_SQL, [*table, *column])? {
                return Err(schema_mismatch(format!("missing column {table}.{column}")));
            }
        }
    }
    for index in indexes {
        if !sqlite_exists(conn, MASTER_EXISTS_SQL, ["index", *index])? {
            return Err(schema_mismatch(format!("missing index {index}")));
        }
    }
    Ok(())
}

fn sqlite_exists(conn: &Connection, sql: &str, params: [&str; 2]) -> rusqlite::Result<bool> {
    conn.query_row(sql, params, |row| row.get(0))
}

fn schema_mismatch(detail: String) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_SCHEMA),
        Some(format!("USER_DB_SCHEMA_MISMATCH: {detail}")),
    )
}
