//! 对话消息正文的唯一读写入口（v49 起每段一行，表 `segment_row`）。
//!
//! v48 及以前整条对话的段数组存成 `segment` 表里的一行 JSON（下称旧格式）。旧格式只作为
//! 兼容层保留：读取时某对话没有逐段行就按旧格式读；任何一次完整写入都会写成逐段行并删掉
//! 该对话的旧格式行。旧格式行只在两种情况下继续存在：迁移时转换结果与原数组不一致（保留原样，
//! 不冒丢数据的险），或写入的正文本身不是 JSON 数组（原样存，读出逐字节不变）。
//!
//! 读出顺序按 `(seq_no, created_at_ms, ord)`，与前端 `sortSegments` 一致；`ord` 是写入时的
//! 数组下标，增量追加的段取当前最大值 + 1，同序号同时间的段因此保持原先的相对顺序。
//!
//! `thread.content_revision` 是正文的乐观并发版本：每次写入取 `max(旧值 + 1, 当前毫秒)`，
//! 单调递增，删除后同 id 重建的对话也不会撞上旧值。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use super::migration::write_schema_version;

pub const TABLE_SEGMENT_ROW: &str = "segment_row";
pub const INDEX_SEGMENT_ROW_ORDER: &str = "idx_segment_row_order";
pub const INDEX_SEGMENT_ROW_SEG: &str = "idx_segment_row_seg";

const CREATE_SEGMENT_ROW: &str = r"
CREATE TABLE IF NOT EXISTS segment_row (
    thread_id     TEXT NOT NULL,
    ord           INTEGER NOT NULL,
    seg_id        TEXT NOT NULL DEFAULT '',
    seq_no        INTEGER,
    created_at_ms INTEGER,
    content_json  TEXT NOT NULL,
    PRIMARY KEY (thread_id, ord),
    FOREIGN KEY (thread_id) REFERENCES thread(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_segment_row_order
ON segment_row(thread_id, seq_no, created_at_ms, ord);
CREATE INDEX IF NOT EXISTS idx_segment_row_seg ON segment_row(thread_id, seg_id);
";

const SELECT_ROWS: &str = "SELECT content_json FROM segment_row WHERE thread_id = ?1 \
     ORDER BY seq_no, created_at_ms, ord";
pub(super) const INSERT_ROW: &str = "INSERT INTO segment_row \
     (thread_id, ord, seg_id, seq_no, created_at_ms, content_json) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)";

/// 增量写入被拒绝的原因；调用方回滚事务后改走完整写入。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PatchRefusal {
    /// 该对话仍是旧格式，没有逐段行可改。
    LegacyFormat,
    /// 段没有 id，无法定位。
    MissingId,
    /// 同一 id 对应多行（旧数据里重复的 id），无法确定改哪一行。
    AmbiguousId(String),
}

pub(crate) fn is_missing_table(error: &rusqlite::Error) -> bool {
    error.to_string().contains("no such table")
}

pub(super) fn json_error(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

pub(super) fn seg_id(segment: &Value) -> &str {
    segment
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

pub(super) fn seq_no(segment: &Value) -> Option<i64> {
    segment.get("seqNo").and_then(Value::as_i64)
}

pub(super) fn created_at(segment: &Value) -> Option<i64> {
    segment.get("createdAt").and_then(Value::as_i64)
}

/// 对话正文（JSON 数组文本）；既没有逐段行也没有旧格式行时返回 `None`。
///
/// 源库可能是更早版本、还没有 `segment_row` 表（数据找回读取其他库时），此时只读旧格式。
pub fn read(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<String>> {
    if let Some(content) = read_rows(conn, thread_id)? {
        return Ok(Some(content));
    }
    read_legacy(conn, thread_id)
}

fn read_rows(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<String>> {
    let mut statement = match conn.prepare_cached(SELECT_ROWS) {
        Ok(statement) => statement,
        Err(error) if is_missing_table(&error) => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut rows = statement.query([thread_id])?;
    let mut out = String::from("[");
    let mut empty = true;
    while let Some(row) = rows.next()? {
        if !empty {
            out.push(',');
        }
        out.push_str(&row.get::<_, String>(0)?);
        empty = false;
    }
    if empty {
        return Ok(None);
    }
    out.push(']');
    Ok(Some(out))
}

fn read_legacy(conn: &Connection, thread_id: &str) -> rusqlite::Result<Option<String>> {
    match conn
        .query_row(
            "SELECT content_json FROM segment WHERE thread_id = ?1 ORDER BY created_at DESC LIMIT 1",
            [thread_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
    {
        Err(error) if is_missing_table(&error) => Ok(None),
        other => other,
    }
}

pub(super) fn has_legacy(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    match conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM segment WHERE thread_id = ?1)",
        [thread_id],
        |row| row.get(0),
    ) {
        Err(error) if is_missing_table(&error) => Ok(false),
        other => other,
    }
}

fn delete_ignoring_missing(conn: &Connection, sql: &str, thread_id: &str) -> rusqlite::Result<()> {
    match conn.execute(sql, [thread_id]) {
        Err(error) if is_missing_table(&error) => Ok(()),
        other => other.map(|_| ()),
    }
}

fn delete_legacy(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    delete_ignoring_missing(conn, "DELETE FROM segment WHERE thread_id = ?1", thread_id)
}

fn delete_rows(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    delete_ignoring_missing(
        conn,
        "DELETE FROM segment_row WHERE thread_id = ?1",
        thread_id,
    )
}

fn insert_rows(conn: &Connection, thread_id: &str, segments: &[Value]) -> rusqlite::Result<()> {
    let mut insert = conn.prepare_cached(INSERT_ROW)?;
    for (ord, segment) in segments.iter().enumerate() {
        insert.execute(params![
            thread_id,
            ord as i64,
            seg_id(segment),
            seq_no(segment),
            created_at(segment),
            serde_json::to_string(segment).map_err(json_error)?,
        ])?;
    }
    Ok(())
}

/// 当前正文版本；对话不存在时为 0。
pub fn revision(conn: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
    Ok(conn
        .query_row(
            "SELECT content_revision FROM thread WHERE id = ?1",
            [thread_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .unwrap_or(0))
}

pub(super) fn bump_revision(conn: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
    conn.execute(
        "UPDATE thread SET content_revision = MAX(content_revision + 1, ?2) WHERE id = ?1",
        params![thread_id, chrono::Utc::now().timestamp_millis()],
    )?;
    revision(conn, thread_id)
}

/// 用已解析的段数组整体替换正文，返回新的正文版本。
pub fn write_segments(
    conn: &Connection,
    thread_id: &str,
    segments: &[Value],
) -> rusqlite::Result<i64> {
    delete_rows(conn, thread_id)?;
    delete_legacy(conn, thread_id)?;
    insert_rows(conn, thread_id, segments)?;
    bump_revision(conn, thread_id)
}

/// 整体替换正文，返回新的正文版本。
pub fn write(conn: &Connection, thread_id: &str, data: &str) -> rusqlite::Result<i64> {
    match serde_json::from_str::<Vec<Value>>(data) {
        Ok(segments) => write_segments(conn, thread_id, &segments),
        Err(_) => {
            delete_rows(conn, thread_id)?;
            delete_legacy(conn, thread_id)?;
            conn.execute(
                "INSERT INTO segment (id, thread_id, content_json, created_at) VALUES (?1, ?1, ?2, ?3)",
                params![
                    thread_id,
                    data,
                    chrono::Utc::now().timestamp_millis().to_string()
                ],
            )?;
            bump_revision(conn, thread_id)
        }
    }
}

/// 只改动给出的段：`upserts` 按段 id 原位替换或追加，`removed_ids` 删除。
/// 拒绝时可能已改了一部分，调用方必须回滚所在事务。
pub fn patch(
    conn: &Connection,
    thread_id: &str,
    upserts: &[Value],
    removed_ids: &[String],
) -> rusqlite::Result<Result<i64, PatchRefusal>> {
    if has_legacy(conn, thread_id)? {
        return Ok(Err(PatchRefusal::LegacyFormat));
    }
    {
        let mut delete =
            conn.prepare_cached("DELETE FROM segment_row WHERE thread_id = ?1 AND seg_id = ?2")?;
        for id in removed_ids {
            if id.is_empty() {
                return Ok(Err(PatchRefusal::MissingId));
            }
            delete.execute(params![thread_id, id])?;
        }
        let mut count = conn.prepare_cached(
            "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1 AND seg_id = ?2",
        )?;
        let mut update = conn.prepare_cached(
            "UPDATE segment_row SET seq_no = ?3, created_at_ms = ?4, content_json = ?5 \
             WHERE thread_id = ?1 AND seg_id = ?2",
        )?;
        let mut append = conn.prepare_cached(
            "INSERT INTO segment_row (thread_id, ord, seg_id, seq_no, created_at_ms, content_json) \
             SELECT ?1, COALESCE(MAX(ord), -1) + 1, ?2, ?3, ?4, ?5 \
             FROM segment_row WHERE thread_id = ?1",
        )?;
        for segment in upserts {
            let id = seg_id(segment);
            if id.is_empty() {
                return Ok(Err(PatchRefusal::MissingId));
            }
            let content = serde_json::to_string(segment).map_err(json_error)?;
            let (seq, created) = (seq_no(segment), created_at(segment));
            match count.query_row(params![thread_id, id], |row| row.get::<_, i64>(0))? {
                0 => append.execute(params![thread_id, id, seq, created, content])?,
                1 => update.execute(params![thread_id, id, seq, created, content])?,
                _ => return Ok(Err(PatchRefusal::AmbiguousId(id.to_owned()))),
            };
        }
    }
    Ok(Ok(bump_revision(conn, thread_id)?))
}

/// 有 id 的段数（`thread.msg_count` 的口径）。
pub fn message_count(conn: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM segment_row WHERE thread_id = ?1 AND seg_id <> ''",
        [thread_id],
        |row| row.get(0),
    )
}

/// 删除对话的全部正文（逐段行与旧格式行）。
pub fn delete(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    delete_rows(conn, thread_id)?;
    delete_legacy(conn, thread_id)
}

/// 所有存有正文的对话 id（两种格式的并集）。
pub fn thread_ids_with_content(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut ids = Vec::new();
    for sql in [
        "SELECT DISTINCT thread_id FROM segment_row",
        "SELECT DISTINCT thread_id FROM segment",
    ] {
        let mut statement = match conn.prepare(sql) {
            Ok(statement) => statement,
            Err(error) if is_missing_table(&error) => continue,
            Err(error) => return Err(error),
        };
        for id in statement.query_map([], |row| row.get::<_, String>(0))? {
            ids.push(id?);
        }
    }
    ids.sort();
    ids.dedup();
    Ok(ids)
}

fn table_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |row| row.get(0),
    )
}

/// 单个对话从旧格式转成逐段行；读回与原数组逐段相等才删旧格式行。
/// 返回是否已转换（`false` 表示原样保留旧格式）。
fn convert_legacy_thread(conn: &Connection, thread_id: &str) -> rusqlite::Result<bool> {
    let Some(raw) = read_legacy(conn, thread_id)? else {
        return Ok(false);
    };
    let Ok(original) = serde_json::from_str::<Vec<Value>>(&raw) else {
        tracing::warn!(
            thread_id,
            "segment_row migration: content is not a JSON array, kept as is"
        );
        return Ok(false);
    };
    insert_rows(conn, thread_id, &original)?;
    let restored = read_rows(conn, thread_id)?
        .map(|content| serde_json::from_str::<Vec<Value>>(&content))
        .transpose()
        .map_err(json_error)?
        .unwrap_or_default();
    if restored != original {
        delete_rows(conn, thread_id)?;
        tracing::warn!(
            thread_id,
            "segment_row migration: round trip differs from the original, kept as is"
        );
        return Ok(false);
    }
    delete_legacy(conn, thread_id)?;
    Ok(true)
}

/// v49：建逐段行表、`thread.content_revision` 列，并把旧格式正文逐对话转换。
/// 建表、转换与版本号写入在同一个事务里：中途失败或进程被杀都整体回到 v48，下次启动重来。
pub(super) fn migrate_v48_to_v49(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(CREATE_SEGMENT_ROW)?;
    if table_exists(&transaction, "thread")? {
        let has_revision = transaction
            .prepare("PRAGMA table_info(thread)")?
            .query_map([], |row| row.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .iter()
            .any(|column| column == "content_revision");
        if !has_revision {
            transaction.execute(
                "ALTER TABLE thread ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
    }
    if table_exists(&transaction, "segment")? {
        let thread_ids: Vec<String> = transaction
            .prepare("SELECT DISTINCT thread_id FROM segment")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let (mut converted, mut kept) = (0usize, 0usize);
        let total = thread_ids.len() as u64;
        for (index, thread_id) in thread_ids.iter().enumerate() {
            if convert_legacy_thread(&transaction, thread_id)? {
                converted += 1;
            } else {
                kept += 1;
            }
            super::upgrade_progress::report(
                super::upgrade_progress::StorageUpgradePhase::Convert,
                index as u64 + 1,
                total,
            );
        }
        tracing::info!(converted, kept, "segment_row migration finished");
    }
    write_schema_version(&transaction, 49)?;
    transaction.commit()
}

#[cfg(test)]
#[path = "thread_content_tests.rs"]
mod tests;
