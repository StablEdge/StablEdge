//! 主从关系连同对端标题、项目名的只读查询：供每轮请求的 head `co_conversations` /
//! `lead_conversation`（`docs/mode/主从对话归属方案.md` §6.2）。只读不写，规则在
//! `crate::thread_link::turn_context`。

use rusqlite::{Connection, OptionalExtension, Row};

use super::thread_link::is_cross_workspace;

/// 关系另一端的对话：id、标题、所属项目，以及两端是否跨项目（按两端当前所属项目实时算）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedThread {
    pub thread_id: String,
    pub title: String,
    pub workspace_name: Option<String>,
    pub cross_workspace: bool,
}

/// 列顺序：对端 id、对端标题、对端项目名、从对话项目、主对话项目。
fn linked_from_row(row: &Row<'_>) -> rusqlite::Result<LinkedThread> {
    let slave_ws: Option<String> = row.get(3)?;
    let master_ws: Option<String> = row.get(4)?;
    Ok(LinkedThread {
        thread_id: row.get(0)?,
        title: row.get(1)?,
        workspace_name: row.get(2)?,
        cross_workspace: is_cross_workspace(slave_ws.as_deref(), master_ws.as_deref()),
    })
}

/// 主对话名下的从对话，按 `sort_order`；两端都还在的行才算。
pub fn sub_conversations(
    conn: &Connection,
    master_thread_id: &str,
) -> rusqlite::Result<Vec<LinkedThread>> {
    let mut statement = conn.prepare(
        "SELECT l.slave_thread_id, s.title, w.name, s.workspace_uuid, m.workspace_uuid
         FROM thread_link l
         JOIN thread s ON s.id = l.slave_thread_id
         JOIN thread m ON m.id = l.master_thread_id
         LEFT JOIN workspace w ON w.uuid = s.workspace_uuid
         WHERE l.master_thread_id = ?1
         ORDER BY l.sort_order, l.slave_thread_id",
    )?;
    let rows = statement.query_map([master_thread_id], linked_from_row)?;
    rows.collect()
}

/// 从对话所挂的主对话；不是从对话（或主对话已不在）时为 `None`。
pub fn main_conversation(
    conn: &Connection,
    slave_thread_id: &str,
) -> rusqlite::Result<Option<LinkedThread>> {
    conn.query_row(
        "SELECT l.master_thread_id, m.title, w.name, s.workspace_uuid, m.workspace_uuid
         FROM thread_link l
         JOIN thread s ON s.id = l.slave_thread_id
         JOIN thread m ON m.id = l.master_thread_id
         LEFT JOIN workspace w ON w.uuid = m.workspace_uuid
         WHERE l.slave_thread_id = ?1",
        [slave_thread_id],
        linked_from_row,
    )
    .optional()
}
