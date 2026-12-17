//! 任务类型列（Q175）：`issue.type` 与 `issue_intake.type`，都可空。
//!
//! 迁移一档自包含：两张表在前面几档都已建好，这一档只加列；加列前先查列是否已存在，
//! 挪了档位号重跑也安全。不改写已有行，老任务、老待接入的类型一律为空。

use super::model::IssueType;
use rusqlite::{Connection, Transaction};

/// 加了类型列的表。
const TYPE_COLUMN_TABLES: &[&str] = &["issue", "issue_intake"];
/// 列名（SQLite 里不是保留字，可直接用）。
pub const TYPE_COLUMN: &str = "type";

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

/// 给 `issue`、`issue_intake` 各加一列可空的 `type TEXT`；已有就跳过。
pub fn migrate_issue_type_columns(tx: &Transaction) -> rusqlite::Result<()> {
    for table in TYPE_COLUMN_TABLES {
        if !has_column(tx, table, TYPE_COLUMN)? {
            tx.execute_batch(&format!(
                "ALTER TABLE {table} ADD COLUMN {TYPE_COLUMN} TEXT;"
            ))?;
        }
    }
    Ok(())
}

/// 读库：认不出的值当空（类型只是展示属性，不因为它让整行读失败）。
pub fn read_type(raw: Option<String>) -> Option<IssueType> {
    raw.as_deref().and_then(IssueType::parse)
}

/// 写库。
pub fn type_text(value: Option<IssueType>) -> Option<&'static str> {
    value.map(IssueType::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_or_missing_type_reads_as_none() {
        assert_eq!(read_type(None), None);
        assert_eq!(read_type(Some("bogus".into())), None);
        assert_eq!(read_type(Some(String::new())), None);
        for value in IssueType::ALL {
            assert_eq!(read_type(Some(value.as_str().into())), Some(*value));
            assert_eq!(type_text(Some(*value)), Some(value.as_str()));
        }
        assert_eq!(type_text(None), None);
    }
}
