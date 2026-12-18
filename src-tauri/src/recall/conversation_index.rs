//! 对话可见内容索引 `conversation_visible_fts` 的写入：整份重建、增量更新与整条删除。
//!
//! FTS 表里的 `thread_id` / `segment_id` 是 UNINDEXED 列，按它们删除要把整张表扫一遍。
//! 所以这里先排除不需要碰索引的写入：
//! - 隐藏线程（子代理执行过程）从不建索引行，保存时直接返回；线程转为隐藏时由
//!   `thread_db::set_thread_hidden` 调 [`delete_thread_index`] 清掉旧行。
//! - 增量保存只改流式段 / 工具段时，改动前后都没有可见段，跳过删除与插入。
//!
//! 真正要删旧行时交给 [`crate::recall::fts_key`]：映射表可信就按 rowid 删，否则整表扫。
//! FTS 与映射必须在同一事务里改，调用方不在事务里时这里自己开一个。

use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde_json::Value;

use super::{visible_content_sql, visible_segment, visible_segments};
use crate::recall::fts_key::{self, Mode};

const SQL_THREAD_VISIBLE: &str = "SELECT COUNT(*) > 0 FROM thread WHERE id = ?1 AND is_hidden = 0";
const SQL_KEY_COUNT_THREAD: &str =
    "SELECT COUNT(*) FROM conversation_visible_fts_key WHERE thread_id = ?1";
const SQL_FTS_COUNT_THREAD: &str =
    "SELECT COUNT(*) FROM conversation_visible_fts WHERE thread_id = ?1";
const EMPTY_ID_LIST: &str = "[]";

/// 调用方已在事务里就直接用，否则开一个 IMMEDIATE 事务包住 FTS 与映射的改动。
fn in_write_tx<T>(
    conn: &Connection,
    op: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    if !conn.is_autocommit() {
        return op(conn);
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let value = op(&tx)?;
    tx.commit()?;
    Ok(value)
}

/// 线程存在且未隐藏。查询失败按不可见处理（与改动前一致）。
fn thread_is_visible(conn: &Connection, thread_id: &str) -> bool {
    conn.query_row(SQL_THREAD_VISIBLE, [thread_id], |row| row.get(0))
        .unwrap_or(false)
}

pub fn reindex_thread(
    conn: &Connection,
    thread_id: &str,
    workspace_uuid: Option<&str>,
    content_json: &str,
) -> rusqlite::Result<()> {
    if !thread_is_visible(conn, thread_id) {
        return Ok(());
    }
    in_write_tx(conn, |conn| {
        let mode = fts_key::mode(conn);
        fts_key::delete_thread(conn, mode, thread_id)?;
        for segment in visible_segments(content_json) {
            fts_key::insert(conn, mode, thread_id, workspace_uuid, &segment)?;
        }
        Ok(())
    })
}

/// 对已解析的段逐条建索引，不在内存中再放一份可见段全集。
pub(crate) fn reindex_segments(
    conn: &Connection,
    thread_id: &str,
    workspace_uuid: Option<&str>,
    segments: &[Value],
) -> rusqlite::Result<()> {
    if !thread_is_visible(conn, thread_id) {
        return Ok(());
    }
    in_write_tx(conn, |conn| {
        let mode = fts_key::mode(conn);
        fts_key::delete_thread(conn, mode, thread_id)?;
        for (index, value) in segments.iter().enumerate() {
            if let Some(segment) = visible_segment(index, value) {
                fts_key::insert(conn, mode, thread_id, workspace_uuid, &segment)?;
            }
        }
        Ok(())
    })
}

/// 按段更新索引后的自检：该线程的索引行数与正文里的可见段数对不上时（从未建过索引的旧导入线程、
/// 旧版本留下的多余行），整份重建，结果与整段重写一致。返回是否重建了。
///
/// 映射可信时按映射表计数（走索引）；否则按 FTS 计数（整表扫，与这时的按段删除同一量级）。
pub fn reindex_if_incomplete(
    conn: &Connection,
    thread_id: &str,
    workspace_uuid: Option<&str>,
    segments: &[Value],
) -> rusqlite::Result<bool> {
    if !thread_is_visible(conn, thread_id) {
        return Ok(false);
    }
    let count_sql = if fts_key::mode(conn) == Mode::Mapped {
        SQL_KEY_COUNT_THREAD
    } else {
        SQL_FTS_COUNT_THREAD
    };
    let indexed: i64 = conn.query_row(count_sql, [thread_id], |row| row.get(0))?;
    let visible = segments
        .iter()
        .filter(|s| super::visible_text(s).is_some())
        .count();
    let expected = i64::try_from(visible).unwrap_or(i64::MAX);
    if indexed == expected {
        return Ok(false);
    }
    tracing::info!(
        thread_id,
        indexed,
        expected,
        "conversation index incomplete; rebuilding thread"
    );
    reindex_segments(conn, thread_id, workspace_uuid, segments)?;
    Ok(true)
}

pub fn delete_thread_index(conn: &Connection, thread_id: &str) -> rusqlite::Result<()> {
    in_write_tx(conn, |conn| {
        fts_key::delete_thread(conn, fts_key::mode(conn), thread_id)
    })
}

/// 本次增量保存涉及的段 id：删除的与改写 / 追加的。
fn touched_ids<'a>(upserts: &'a [Value], removed_ids: &'a [String]) -> Vec<&'a str> {
    removed_ids
        .iter()
        .map(String::as_str)
        .chain(
            upserts
                .iter()
                .filter_map(|segment| segment.get("id").and_then(Value::as_str)),
        )
        .collect()
}

fn id_list_json(ids: &[&str]) -> String {
    serde_json::to_string(ids).unwrap_or_else(|_| EMPTY_ID_LIST.to_owned())
}

/// 这些段 id 在 `segment_row` 里是否有会被可见投影收录的行（即当前已建索引）。
fn any_visible_row(conn: &Connection, thread_id: &str, ids: &[&str]) -> rusqlite::Result<bool> {
    if ids.is_empty() {
        return Ok(false);
    }
    let sql = format!(
        "SELECT EXISTS (
            SELECT 1 FROM segment_row r
            WHERE r.thread_id = ?1
              AND r.seg_id IN (SELECT value FROM json_each(?2))
              AND json_valid(r.content_json)
              AND json_type(r.content_json) = 'object'
              AND {visible}
        )",
        visible = visible_content_sql("r.content_json"),
    );
    conn.query_row(&sql, params![thread_id, id_list_json(ids)], |row| {
        row.get(0)
    })
}

/// 增量保存的索引更新。必须在 `thread_content::patch` 之前用 [`Self::before_patch`] 生成
/// （要看改动前这些段是否可见），改完后在同一事务里 [`Self::apply`]。
///
/// 段从可见变为不可见（或被删除）时，改动前可见，照样删掉旧索引行；改动前后都没有可见段
/// （流式段、工具段）时什么都不做。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SegmentReindex {
    thread_visible: bool,
    indexed_before: bool,
}

impl SegmentReindex {
    pub fn before_patch(
        conn: &Connection,
        thread_id: &str,
        upserts: &[Value],
        removed_ids: &[String],
    ) -> rusqlite::Result<Self> {
        if !thread_is_visible(conn, thread_id) {
            return Ok(Self {
                thread_visible: false,
                indexed_before: false,
            });
        }
        // 映射可信时删除只是几次索引查找，不必按正文推断，直接查映射更准。
        let indexed_before = fts_key::mode(conn) == Mode::Mapped
            || any_visible_row(conn, thread_id, &touched_ids(upserts, removed_ids))?;
        Ok(Self {
            thread_visible: true,
            indexed_before,
        })
    }

    pub fn apply(
        &self,
        conn: &Connection,
        thread_id: &str,
        workspace_uuid: Option<&str>,
        upserts: &[Value],
        removed_ids: &[String],
    ) -> rusqlite::Result<()> {
        if !self.thread_visible {
            return Ok(());
        }
        // 增量保存要求每段都有 id（见 `thread_content::patch`），不会走到按下标生成的兜底 id。
        let inserts: Vec<_> = upserts
            .iter()
            .filter_map(|segment| visible_segment(0, segment))
            .collect();
        if !self.indexed_before && inserts.is_empty() {
            return Ok(());
        }
        // 涉及的段 id 全部删一遍再插回可见的：宁可多删，不留旧内容。
        // 模式在这里重新取：生成计划之后映射可能已被判为不可信。
        let ids = id_list_json(&touched_ids(upserts, removed_ids));
        in_write_tx(conn, |conn| {
            let mode = fts_key::mode(conn);
            fts_key::delete_segments(conn, mode, thread_id, &ids)?;
            for segment in &inserts {
                fts_key::insert(conn, mode, thread_id, workspace_uuid, segment)?;
            }
            Ok(())
        })
    }
}
