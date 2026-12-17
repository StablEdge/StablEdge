use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::generated_memory_contract::MemoryEntry;
use super::memory::{
    db_error, entry_row, json_error, scope_text, source_text, ENTRY_COLUMNS, ENTRY_COLUMN_COUNT,
};
use super::memory_kind::kind_text;
#[cfg(test)]
use crate::storage::db::constants::MEMORY_ERROR_REVISION_CONFLICT;
use crate::storage::db::constants::{
    TABLE_MEMORY_ENTRY, TABLE_MEMORY_ENTRY_AUDIT, TABLE_MEMORY_ENTRY_FTS,
    TABLE_MEMORY_ENTRY_REVISION,
};

pub(super) struct StoredEntry {
    pub entry: MemoryEntry,
    pub revision: i64,
    pub deleted_at: Option<i64>,
}

#[derive(Clone, Copy)]
pub struct MemoryAuditContext<'a> {
    pub approval_receipt_id: &'a str,
    pub decision_source: &'a str,
    pub parent_thread_id: &'a str,
    pub tool_call_id: &'a str,
}

pub(super) fn immediate(conn: &mut Connection) -> Result<Transaction<'_>, String> {
    conn.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)
}

pub(super) fn clean_source_ref(source_ref: Option<&str>) -> Option<String> {
    source_ref
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub(super) fn insert_main(conn: &Connection, entry: &MemoryEntry) -> Result<(), String> {
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY} \
             (id,scope,workspace_uuid,text,tags_json,source,source_ref,created_at,updated_at,\
              revision,kind,title) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,1,?10,?11)"
        ),
        params![
            entry.id,
            scope_text(entry.scope),
            entry.workspace_uuid,
            entry.text,
            serde_json::to_string(&entry.tags).map_err(json_error)?,
            source_text(entry.source),
            entry.source_ref,
            entry.created_at,
            entry.updated_at,
            kind_text(entry.kind),
            entry.title
        ],
    )
    .map_err(db_error)?;
    Ok(())
}

pub(super) fn load_entry(
    conn: &Connection,
    id: &str,
    workspace_uuid: Option<&str>,
) -> Result<Option<StoredEntry>, String> {
    conn.query_row(
        &format!(
            "SELECT {ENTRY_COLUMNS},revision,deleted_at FROM {TABLE_MEMORY_ENTRY} WHERE id=?1 AND \
             ((scope='user' AND workspace_uuid IS NULL) OR (scope='project' AND workspace_uuid=?2))"
        ),
        params![id, workspace_uuid],
        |row| {
            Ok(StoredEntry {
                entry: entry_row(row)?,
                revision: row.get(ENTRY_COLUMN_COUNT)?,
                deleted_at: row.get(ENTRY_COLUMN_COUNT + 1)?,
            })
        },
    )
    .optional()
    .map_err(db_error)
}

pub(super) fn insert_snapshot(
    conn: &Connection,
    entry: &MemoryEntry,
    revision: i64,
    deleted_at: Option<i64>,
) -> Result<(), String> {
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY_REVISION} \
             (entry_id,revision,scope,workspace_uuid,text,tags_json,source,source_ref,\
              created_at,updated_at,deleted_at,kind,title) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)"
        ),
        params![
            entry.id,
            revision,
            scope_text(entry.scope),
            entry.workspace_uuid,
            entry.text,
            serde_json::to_string(&entry.tags).map_err(json_error)?,
            source_text(entry.source),
            entry.source_ref,
            entry.created_at,
            entry.updated_at,
            deleted_at,
            kind_text(entry.kind),
            entry.title
        ],
    )
    .map_err(db_error)?;
    Ok(())
}

pub(super) fn insert_audit(
    conn: &Connection,
    entry: &MemoryEntry,
    revision: i64,
    action: &str,
    occurred_at: i64,
    context: Option<MemoryAuditContext<'_>>,
) -> Result<(), String> {
    let (receipt_id, decision_source, parent_thread_id, tool_call_id) = context
        .map(|value| {
            (
                Some(value.approval_receipt_id),
                Some(value.decision_source),
                Some(value.parent_thread_id),
                Some(value.tool_call_id),
            )
        })
        .unwrap_or((None, None, None, None));
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY_AUDIT} \
             (entry_id,revision,action,scope,workspace_uuid,occurred_at,approval_receipt_id,\
              decision_source,parent_thread_id,tool_call_id) \
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"
        ),
        params![
            entry.id,
            revision,
            action,
            scope_text(entry.scope),
            entry.workspace_uuid,
            occurred_at,
            receipt_id,
            decision_source,
            parent_thread_id,
            tool_call_id
        ],
    )
    .map_err(db_error)?;
    Ok(())
}

pub(super) fn index_entry(conn: &Connection, entry: &MemoryEntry) -> Result<(), String> {
    conn.execute(
        &format!("INSERT INTO {TABLE_MEMORY_ENTRY_FTS} (id,text,tags,title) VALUES (?1,?2,?3,?4)"),
        params![entry.id, entry.text, entry.tags.join(" "), entry.title],
    )
    .map_err(db_error)?;
    Ok(())
}

pub(super) fn replace_index(conn: &Connection, entry: &MemoryEntry) -> Result<(), String> {
    conn.execute(
        &format!("DELETE FROM {TABLE_MEMORY_ENTRY_FTS} WHERE id=?1"),
        [&entry.id],
    )
    .map_err(db_error)?;
    index_entry(conn, entry)
}

pub(super) fn current_revision(conn: &Connection, id: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        &format!("SELECT revision FROM {TABLE_MEMORY_ENTRY} WHERE id=?1"),
        [id],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_error)
}

#[cfg(test)]
pub(super) fn conflict_error(actual_revision: i64) -> String {
    format!("{MEMORY_ERROR_REVISION_CONFLICT}: actual revision is {actual_revision}")
}
