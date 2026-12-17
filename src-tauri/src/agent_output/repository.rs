use super::constants::SOURCE_REFERENCE;
use super::types::AgentOutputRow;
use crate::security::path_norm::external_string;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub(crate) struct NewAgentOutput<'a> {
    pub id: &'a str,
    pub idempotency_key: &'a str,
    pub workspace_uuid: Option<&'a str>,
    pub thread_id: &'a str,
    pub turn_id: &'a str,
    pub stream_id: Option<&'a str>,
    pub tool_call_id: Option<&'a str>,
    pub file_name: &'a str,
    pub stored_path: &'a str,
    pub file_size: i64,
    pub mime_type: &'a str,
    pub title: &'a str,
    pub description: &'a str,
    pub source: &'a str,
    pub primary: bool,
    pub created_at: i64,
}

pub(crate) const SELECT_COLUMNS: &str =
    "id, idempotency_key, workspace_uuid, thread_id, turn_id, stream_id, \
tool_call_id, file_name, stored_path, file_size, mime_type, title, description, source, \
\"primary\", created_at";

/// 幂等写入；返回 `(行, 本次是否新插入)`。同 `idempotency_key` 已存在时原样返回旧行。
pub(crate) fn insert_idempotent(
    conn: &Connection,
    item: &NewAgentOutput<'_>,
) -> rusqlite::Result<(AgentOutputRow, bool)> {
    let inserted = conn.execute(
        "INSERT INTO output (
            id, idempotency_key, workspace_uuid, thread_id, turn_id, stream_id, tool_call_id,
            file_name, stored_path, file_size, mime_type, title, description,
            source, \"primary\", created_at
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16
         ) ON CONFLICT(idempotency_key) DO NOTHING",
        params![
            item.id,
            item.idempotency_key,
            item.workspace_uuid,
            item.thread_id,
            item.turn_id,
            item.stream_id,
            item.tool_call_id,
            item.file_name,
            item.stored_path,
            item.file_size,
            item.mime_type,
            item.title,
            item.description,
            item.source,
            item.primary as i64,
            item.created_at,
        ],
    )? > 0;
    let row = get_by_idempotency_key(conn, item.idempotency_key)?
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    Ok((row, inserted))
}

pub(crate) fn workspace_for_thread(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT workspace_uuid FROM thread WHERE id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .optional()
    .map(Option::flatten)
}

pub(crate) fn list_thread(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Vec<AgentOutputRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SELECT_COLUMNS} FROM output
         WHERE thread_id = ?1 ORDER BY created_at ASC, id ASC"
    ))?;
    let rows = stmt.query_map([thread_id], row_from_sql)?.collect();
    rows
}

/// 这一轮（`stream_id`）真正产出的交付物。
///
/// 三个条件都不能少：
/// - `stream_id` 是渠道轮次唯一可靠的本轮过滤键——那条链路不写 `turn_id`，用 `thread_id`
///   会把几天前的产物一起发出去；
/// - `primary = 1` 只留"这就是要给人的东西"，把中间文件挡在外面；
/// - 排除 `source = 'reference'`，那是模型引用过的既有文件，不是它做出来的。
pub(crate) fn list_by_stream(
    conn: &Connection,
    thread_id: &str,
    stream_id: &str,
) -> rusqlite::Result<Vec<AgentOutputRow>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {SELECT_COLUMNS} FROM output
         WHERE thread_id = ?1 AND stream_id = ?2 AND \"primary\" = 1 AND source <> ?3
         ORDER BY created_at ASC, id ASC"
    ))?;
    let rows = stmt
        .query_map(
            params![thread_id, stream_id, SOURCE_REFERENCE],
            row_from_sql,
        )?
        .collect();
    rows
}

pub(crate) fn list_ids_and_paths(conn: &Connection) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT id, stored_path FROM output")?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect();
    rows
}

pub(crate) fn delete_ids(conn: &mut Connection, ids: &[String]) -> rusqlite::Result<u64> {
    let transaction = conn.transaction()?;
    let mut deleted = 0u64;
    for id in ids {
        deleted += transaction.execute("DELETE FROM output WHERE id = ?1", [id])? as u64;
    }
    transaction.commit()?;
    Ok(deleted)
}

pub(crate) fn get_by_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<AgentOutputRow>> {
    conn.query_row(
        &format!("SELECT {SELECT_COLUMNS} FROM output WHERE id = ?1"),
        [id],
        row_from_sql,
    )
    .optional()
}

fn get_by_idempotency_key(
    conn: &Connection,
    key: &str,
) -> rusqlite::Result<Option<AgentOutputRow>> {
    conn.query_row(
        &format!("SELECT {SELECT_COLUMNS} FROM output WHERE idempotency_key = ?1"),
        [key],
        row_from_sql,
    )
    .optional()
}

pub(crate) fn row_from_sql(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentOutputRow> {
    let stored_path: String = row.get(8)?;
    Ok(AgentOutputRow {
        id: row.get(0)?,
        idempotency_key: row.get(1)?,
        workspace_uuid: row.get(2)?,
        thread_id: row.get(3)?,
        turn_id: row.get(4)?,
        stream_id: row.get(5)?,
        tool_call_id: row.get(6)?,
        file_name: row.get(7)?,
        // 写入端现在会去掉 `\\?\`，但修复之前入库的每一行都还带着它——那些产物
        // 卡片一点「渲染」就是打不开的 `file:////%3F/...`。读出口一并归一，老数据
        // 无需迁移即可恢复可用。
        stored_path: external_string(Path::new(&stored_path)),
        file_size: row.get(9)?,
        mime_type: row.get(10)?,
        title: row.get(11)?,
        description: row.get(12)?,
        source: row.get(13)?,
        primary: row.get::<_, i64>(14)? != 0,
        created_at: row.get(15)?,
    })
}
