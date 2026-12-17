//! 长期记忆 v50：深刻 / 经验两种记忆、经验标题、标题参与检索。
//!
//! 迁移规则与门禁见 `docs/长期记忆分层方案.md` §8。只加列、归类、生成标题，
//! 不改写 `text`、`tags_json`、`created_at`、`deleted_at`。

use super::constants::{
    INDEX_MEMORY_SCOPE_WORKSPACE_KIND, TABLE_MEMORY_ENTRY, TABLE_MEMORY_ENTRY_AUDIT,
    TABLE_MEMORY_ENTRY_FTS, TABLE_MEMORY_ENTRY_REVISION,
};
use super::migration::write_schema_version;
use crate::recall::generated_memory_contract::{
    MEMORY_DEEP_MAX_CHARS, MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE, MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
};
use crate::recall::memory_kind::{
    char_count, derive_title, MEMORY_KIND_DEEP, MEMORY_KIND_EXPERIENCE,
};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use std::collections::HashMap;

const KIND_COLUMN: &str =
    "kind TEXT NOT NULL DEFAULT 'experience' CHECK (kind IN ('deep', 'experience'))";
const TITLE_COLUMN: &str = "title TEXT NOT NULL DEFAULT ''";

pub(super) fn migrate_v49_to_v50(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    migrate_v49_to_v50_inner(&tx, chrono::Utc::now().timestamp_millis())?;
    tx.commit()
}

fn migrate_v49_to_v50_inner(conn: &Connection, now: i64) -> rusqlite::Result<()> {
    for table in [TABLE_MEMORY_ENTRY, TABLE_MEMORY_ENTRY_REVISION] {
        super::memory_schema::ensure_column(conn, table, "kind", KIND_COLUMN)?;
        super::memory_schema::ensure_column(conn, table, "title", TITLE_COLUMN)?;
    }
    conn.execute_batch(&format!(
        "CREATE INDEX IF NOT EXISTS {INDEX_MEMORY_SCOPE_WORKSPACE_KIND}
         ON {TABLE_MEMORY_ENTRY}(scope, workspace_uuid, kind, deleted_at);"
    ))?;
    rebuild_audit_table(conn)?;
    classify_entries(conn, now)?;
    rebuild_fts(conn)?;
    write_schema_version(conn, 50)
}

/// SQLite 改不了 CHECK：按原列重建审计表，数据原样复制，action 增加 promote / demote。
fn rebuild_audit_table(conn: &Connection) -> rusqlite::Result<()> {
    let sql: String = conn.query_row(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=?1",
        [TABLE_MEMORY_ENTRY_AUDIT],
        |row| row.get(0),
    )?;
    if sql.contains("'promote'") {
        return Ok(());
    }
    conn.execute_batch(&format!(
        "
CREATE TABLE {TABLE_MEMORY_ENTRY_AUDIT}_v50 (
    audit_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_id       TEXT NOT NULL,
    revision       INTEGER NOT NULL,
    action         TEXT NOT NULL CHECK (
        action IN ('migrate', 'append', 'update', 'forget', 'restore', 'import', 'promote', 'demote')
    ),
    scope          TEXT NOT NULL,
    workspace_uuid TEXT,
    occurred_at    INTEGER NOT NULL,
    approval_receipt_id TEXT,
    decision_source TEXT,
    parent_thread_id TEXT,
    tool_call_id TEXT,
    FOREIGN KEY (entry_id) REFERENCES {TABLE_MEMORY_ENTRY}(id) ON DELETE CASCADE
);
INSERT INTO {TABLE_MEMORY_ENTRY_AUDIT}_v50 (
    audit_id, entry_id, revision, action, scope, workspace_uuid, occurred_at,
    approval_receipt_id, decision_source, parent_thread_id, tool_call_id
)
SELECT audit_id, entry_id, revision, action, scope, workspace_uuid, occurred_at,
       approval_receipt_id, decision_source, parent_thread_id, tool_call_id
FROM {TABLE_MEMORY_ENTRY_AUDIT};
DROP TABLE {TABLE_MEMORY_ENTRY_AUDIT};
ALTER TABLE {TABLE_MEMORY_ENTRY_AUDIT}_v50 RENAME TO {TABLE_MEMORY_ENTRY_AUDIT};
CREATE INDEX IF NOT EXISTS idx_memory_audit_entry_occurred
ON {TABLE_MEMORY_ENTRY_AUDIT}(entry_id, occurred_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_audit_approval_receipt
ON {TABLE_MEMORY_ENTRY_AUDIT}(approval_receipt_id)
WHERE approval_receipt_id IS NOT NULL;
"
    ))
}

struct Pending {
    id: String,
    scope: String,
    workspace_uuid: Option<String>,
    text: String,
}

#[derive(Default)]
struct DeepUsage {
    entries: usize,
    chars: usize,
}

/// 未删除且仍为默认值（`experience` + 空标题）的条目才归类，重复执行不会再动已归类的条目。
fn classify_entries(conn: &Connection, now: i64) -> rusqlite::Result<()> {
    let mut usage: HashMap<(String, Option<String>), DeepUsage> = HashMap::new();
    {
        let mut stmt = conn.prepare(&format!(
            "SELECT scope, workspace_uuid, text FROM {TABLE_MEMORY_ENTRY}
             WHERE deleted_at IS NULL AND kind = '{MEMORY_KIND_DEEP}'"
        ))?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (scope, workspace_uuid, text) = row?;
            let entry = usage.entry((scope, workspace_uuid)).or_default();
            entry.entries += 1;
            entry.chars += char_count(&text);
        }
    }
    let pending = {
        let mut stmt = conn.prepare(&format!(
            "SELECT id, scope, workspace_uuid, text FROM {TABLE_MEMORY_ENTRY}
             WHERE deleted_at IS NULL AND kind = '{MEMORY_KIND_EXPERIENCE}' AND title = ''
             ORDER BY created_at ASC, id ASC"
        ))?;
        let rows = stmt.query_map([], |row| {
            Ok(Pending {
                id: row.get(0)?,
                scope: row.get(1)?,
                workspace_uuid: row.get(2)?,
                text: row.get(3)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for entry in pending {
        let chars = char_count(&entry.text);
        let used = usage
            .entry((entry.scope.clone(), entry.workspace_uuid.clone()))
            .or_default();
        let deep = entry.scope == "user"
            && chars <= MEMORY_DEEP_MAX_CHARS
            && used.entries < MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE
            && used.chars + chars <= MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE;
        let (kind, title) = if deep {
            used.entries += 1;
            used.chars += chars;
            (MEMORY_KIND_DEEP, String::new())
        } else {
            (MEMORY_KIND_EXPERIENCE, derive_title(&entry.text))
        };
        record_classification(conn, &entry.id, kind, &title, now)?;
    }
    Ok(())
}

fn record_classification(
    conn: &Connection,
    id: &str,
    kind: &str,
    title: &str,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "UPDATE {TABLE_MEMORY_ENTRY} SET kind = ?2, title = ?3, revision = revision + 1
             WHERE id = ?1"
        ),
        params![id, kind, title],
    )?;
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY_REVISION} (
                entry_id, revision, scope, workspace_uuid, text, tags_json, source, source_ref,
                created_at, updated_at, deleted_at, kind, title
             )
             SELECT id, revision, scope, workspace_uuid, text, tags_json, source, source_ref,
                    created_at, updated_at, deleted_at, kind, title
             FROM {TABLE_MEMORY_ENTRY} WHERE id = ?1"
        ),
        [id],
    )?;
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_MEMORY_ENTRY_AUDIT} (
                entry_id, revision, action, scope, workspace_uuid, occurred_at
             )
             SELECT id, revision, 'migrate', scope, workspace_uuid, ?2
             FROM {TABLE_MEMORY_ENTRY} WHERE id = ?1"
        ),
        params![id, now],
    )?;
    Ok(())
}

/// `title` 放在末列，`snippet(..., 1, ...)` 仍指向正文。
fn rebuild_fts(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        "
DROP TABLE IF EXISTS {TABLE_MEMORY_ENTRY_FTS};
CREATE VIRTUAL TABLE {TABLE_MEMORY_ENTRY_FTS}
USING fts5(id UNINDEXED, text, tags, title);
INSERT INTO {TABLE_MEMORY_ENTRY_FTS} (id, text, tags, title)
SELECT id, text, trim(replace(replace(tags_json, '[', ''), ']', '')), title
FROM {TABLE_MEMORY_ENTRY}
WHERE deleted_at IS NULL;
"
    ))
}

#[cfg(test)]
#[path = "memory_kind_schema_tests.rs"]
mod tests;
