//! `workspace_member` 表行读写（多项目联调组成员清单，v21）。
//!
//! 约束校验（成员数、position 顺序、别名合法性）在
//! [`crate::storage::workspace_composite`]；本模块只做行级 SQL。

use rusqlite::{params, Connection};
use std::path::PathBuf;

/// 联调组成员行。`member_uuid` 引用已登记的成员 workspace（kind 等元数据
/// 单一来源在成员行）；`member_path` / `member_name` 为解析用快照。
#[derive(Debug, Clone)]
pub struct WorkspaceMemberRow {
    pub composite_uuid: String,
    pub member_uuid: String,
    pub member_path: PathBuf,
    pub member_name: String,
    pub role_description: String,
    pub is_primary: bool,
    pub position: i64,
}

fn row_to_member(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkspaceMemberRow> {
    Ok(WorkspaceMemberRow {
        composite_uuid: row.get(0)?,
        member_uuid: row.get(1)?,
        member_path: PathBuf::from(row.get::<_, String>(2)?),
        member_name: row.get(3)?,
        role_description: row.get(4)?,
        is_primary: row.get::<_, i64>(5)? != 0,
        position: row.get(6)?,
    })
}

const MEMBER_SELECT_COLUMNS: &str = "composite_uuid, member_uuid, member_path, member_name, \
     role_description, is_primary, position";

/// 插入成员行（组内 `member_uuid` / `member_name` 冲突时报错，由上层转译）。
pub fn member_insert(conn: &Connection, row: &WorkspaceMemberRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO workspace_member (
            composite_uuid, member_uuid, member_path, member_name,
            role_description, is_primary, position
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            row.composite_uuid,
            row.member_uuid,
            row.member_path.to_string_lossy().to_string(),
            row.member_name,
            row.role_description,
            row.is_primary as i64,
            row.position,
        ],
    )?;
    Ok(())
}

/// 清空某个联调组的全部成员行（成员表整体替换时的第一步）。
///
/// 成员集合没有稳定的「行身份」可供逐行 diff：改一次成员既可能换人、也可能只调顺序或
/// 别名，而 position 与别名唯一索引都是组内全局约束，逐行 UPDATE 很容易在中途撞索引。
/// 先清后插放在同一事务里，语义简单且不会出现半截状态。
pub fn members_delete_for_composite(
    conn: &Connection,
    composite_uuid: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM workspace_member WHERE composite_uuid = ?1",
        params![composite_uuid],
    )?;
    Ok(())
}

/// 按 position 升序列出联调组全部成员。
pub fn members_list(
    conn: &Connection,
    composite_uuid: &str,
) -> rusqlite::Result<Vec<WorkspaceMemberRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {MEMBER_SELECT_COLUMNS} FROM workspace_member \
         WHERE composite_uuid = ?1 ORDER BY position ASC",
    ))?;
    let rows = stmt.query_map(params![composite_uuid], row_to_member)?;
    rows.collect()
}
