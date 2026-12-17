//! 待办上云（Q242）的本机附加列：`issue` 表 v10 新增的六列，全部可空或带默认值。
//!
//! - `todo_private`：私密标记（默认 0）。上传、拉回都同步；设置私密的命令与界面在第②笔。
//! - `todo_source_type`：UB 行来源（`desktop_issue` / `task` / `approval` / `workflow`）；本机自建
//!   的任务为空，拉回的镜像才写。钩子行（后三种）整行只读，见 `sync::stabledge_guard`。
//! - `todo_executing_device`：执行设备；为空表示本机执行。不是本机时执行区只读。
//! - `todo_role`：本人在这条待办上的角色（self / assignee / assigner / approver）。
//! - `todo_deleted`：墓碑（默认 0）。本机软删后上传 DELETE；拉回 `deleted:true` 时置 1。
//! - `todo_prev_status`：删除前的 UB 统一状态（Q261），恢复时据此决定是否重新打开；恢复后清空。
//!
//! 迁移一档自包含：加列前先查列，可重复执行；不回填已有行。读写只经本模块。

use rusqlite::{params, Connection, OptionalExtension, Transaction};

pub const COL_PRIVATE: &str = "todo_private";
pub const COL_SOURCE_TYPE: &str = "todo_source_type";
pub const COL_EXECUTING_DEVICE: &str = "todo_executing_device";
pub const COL_ROLE: &str = "todo_role";
pub const COL_DELETED: &str = "todo_deleted";
pub const COL_PREV_STATUS: &str = "todo_prev_status";

const ISSUE_TABLE: &str = "issue";
/// 每列的 DDL 类型与默认值（`ALTER TABLE issue ADD COLUMN <列> <定义>`）。
const COLUMNS: &[(&str, &str)] = &[
    (COL_PRIVATE, "INTEGER NOT NULL DEFAULT 0"),
    (COL_SOURCE_TYPE, "TEXT"),
    (COL_EXECUTING_DEVICE, "TEXT"),
    (COL_ROLE, "TEXT"),
    (COL_DELETED, "INTEGER NOT NULL DEFAULT 0"),
    (COL_PREV_STATUS, "TEXT"),
];

fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

/// v9 → v10：给 `issue` 加六列；已有的列跳过。
pub fn migrate_todo_meta_columns(tx: &Transaction) -> rusqlite::Result<()> {
    for (column, definition) in COLUMNS {
        if !has_column(tx, ISSUE_TABLE, column)? {
            tx.execute_batch(&format!(
                "ALTER TABLE {ISSUE_TABLE} ADD COLUMN {column} {definition};"
            ))?;
        }
    }
    Ok(())
}

/// 一条任务的待办附加信息。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TodoMeta {
    pub private: bool,
    pub source_type: Option<String>,
    pub executing_device: Option<String>,
    pub role: Option<String>,
    pub deleted: bool,
    pub prev_status: Option<String>,
}

/// 读；任务不存在时为 `None`。
pub fn get(conn: &Connection, issue_id: &str) -> rusqlite::Result<Option<TodoMeta>> {
    conn.query_row(
        &format!(
            "SELECT {COL_PRIVATE}, {COL_SOURCE_TYPE}, {COL_EXECUTING_DEVICE}, {COL_ROLE},
                 {COL_DELETED}, {COL_PREV_STATUS} FROM {ISSUE_TABLE} WHERE id = ?1"
        ),
        [issue_id],
        |row| {
            Ok(TodoMeta {
                private: row.get(0)?,
                source_type: row.get(1)?,
                executing_device: row.get(2)?,
                role: row.get(3)?,
                deleted: row.get(4)?,
                prev_status: row.get(5)?,
            })
        },
    )
    .optional()
}

/// 改私密标记。`touch` 为真时推进 `updated_at`（本机改动，要排上写回）；拉回时传假。
pub fn set_private(
    conn: &Connection,
    issue_id: &str,
    private: bool,
    touch: Option<i64>,
) -> rusqlite::Result<()> {
    set_flag(conn, issue_id, COL_PRIVATE, private, touch)
}

/// 改墓碑标记（本机软删 / 恢复，或拉回墓碑）。`touch` 同 [`set_private`]。
pub fn set_deleted(
    conn: &Connection,
    issue_id: &str,
    deleted: bool,
    touch: Option<i64>,
) -> rusqlite::Result<()> {
    set_flag(conn, issue_id, COL_DELETED, deleted, touch)
}

fn set_flag(
    conn: &Connection,
    issue_id: &str,
    column: &str,
    value: bool,
    touch: Option<i64>,
) -> rusqlite::Result<()> {
    match touch {
        Some(now) => conn.execute(
            &format!("UPDATE {ISSUE_TABLE} SET {column} = ?1, updated_at = ?2 WHERE id = ?3"),
            params![value, now, issue_id],
        )?,
        None => conn.execute(
            &format!("UPDATE {ISSUE_TABLE} SET {column} = ?1 WHERE id = ?2"),
            params![value, issue_id],
        )?,
    };
    Ok(())
}

/// 记下 / 清掉删除前的状态（不动 `updated_at`，由同一次的 [`set_deleted`] 推进）。
pub fn set_prev_status(
    conn: &Connection,
    issue_id: &str,
    prev_status: Option<&str>,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!("UPDATE {ISSUE_TABLE} SET {COL_PREV_STATUS} = ?1 WHERE id = ?2"),
        params![prev_status, issue_id],
    )?;
    Ok(())
}

/// 写拉回镜像的来源、执行设备与角色（不动 `updated_at`）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn set_mirror(
    conn: &Connection,
    issue_id: &str,
    source_type: Option<&str>,
    executing_device: Option<&str>,
    role: Option<&str>,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE {ISSUE_TABLE} SET {COL_SOURCE_TYPE} = ?1, {COL_EXECUTING_DEVICE} = ?2,
                 {COL_ROLE} = ?3 WHERE id = ?4"
        ),
        params![source_type, executing_device, role, issue_id],
    )?;
    Ok(())
}
