//! 完整保存的差量写：按段 id 比对库里的逐段行，只删、插变化的行。
//!
//! 整段重写会删掉该对话的全部逐段行再逐行插回，并整份重建可见内容索引；上万段的对话一次要写
//! 上万行，长时间占住 `user.db` 写锁，排在后面的写入（额度账本、增量保存）就会撞锁。撤回、
//! 改发、截断这类完整保存通常只动尾部或少数几段，这里改成只动变化的行。
//!
//! # 与整段重写等价
//!
//! 读出顺序是 `(seq_no, created_at_ms, ord)`（见 [`super::thread_content`]），`ord` 只给同序号、
//! 同时间的段排先后。整段重写后 `ord` 就是数组下标；差量写让没变的行保留原来的 `ord`，变化的段
//! 插进前后保留行之间的空位。只要所有行的 `ord` 按新数组顺序严格递增，读出的正文就与整段重写
//! 逐字节一致。空位不够时这一段也改写——宁可多写几行，不破坏顺序。`seq_no` / `created_at_ms`
//! 由正文派生，正文相同的行这两列也相同。`ord` 从 0 起、不取负数；没变的段 `ord` 不变，
//! 分页游标（`recall::conversation_page`）在保存前后仍指同一段。
//!
//! # 退回整段重写
//!
//! [`plan_segments`] 返回 `None` 时调用方照旧整段重写：该对话还有旧格式行、库里
//! 还没有逐段行，或者新数组 / 库里有缺 id、重复 id 的段（按 id 对不上行）。

use rusqlite::{params, Connection};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

use super::thread_content::{
    bump_revision, created_at, has_legacy, is_missing_table, json_error, seg_id, seq_no, INSERT_ROW,
};

const SELECT_EXISTING: &str =
    "SELECT ord, seg_id, content_json FROM segment_row WHERE thread_id = ?1 ORDER BY ord";
const DELETE_BY_ORD: &str = "DELETE FROM segment_row WHERE thread_id = ?1 AND ord = ?2";

struct ExistingRow {
    ord: i64,
    changed: bool,
    // 仅保留有变化的新正文。旧正文从 SQLite 借用，比较完一行即丢。
    replacement: Option<String>,
}

/// 一行待插入的段：分到的 `ord` 与序列化好的正文。
struct PlannedRow {
    ord: i64,
    content: String,
}

/// 差量写计划。先 [`plan_segments`]（只读），调用方据 [`Self::upserts`] / [`Self::removed_ids`] 生成索引
/// 计划后，在同一事务里 [`Self::apply`]。
pub struct SegmentWritePlan {
    delete_ords: Vec<i64>,
    rows: Vec<PlannedRow>,
    upserts: Vec<Value>,
    removed_ids: Vec<String>,
}

impl SegmentWritePlan {
    /// 要新写的段（新增、正文变了，或为保持顺序而挪位的），与 `rows` 一一对应。
    pub fn upserts(&self) -> &[Value] {
        &self.upserts
    }

    /// 新数组里已经没有的段 id。
    pub fn removed_ids(&self) -> &[String] {
        &self.removed_ids
    }

    /// 删掉不保留的行、插入新写的段，并推进正文版本；返回新版本。
    pub fn apply(&self, conn: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
        let mut delete = conn.prepare_cached(DELETE_BY_ORD)?;
        for ord in &self.delete_ords {
            delete.execute(params![thread_id, ord])?;
        }
        let mut insert = conn.prepare_cached(INSERT_ROW)?;
        for (row, segment) in self.rows.iter().zip(&self.upserts) {
            insert.execute(params![
                thread_id,
                row.ord,
                seg_id(segment),
                seq_no(segment),
                created_at(segment),
                row.content,
            ])?;
        }
        bump_revision(conn, thread_id)
    }
}

/// 库里该对话的逐段行，按 id 索引；有缺 id、重复 id 或还没有行时返回 `None`。
fn existing_rows(
    conn: &Connection,
    thread_id: &str,
    incoming: &HashMap<&str, &Value>,
) -> rusqlite::Result<Option<HashMap<String, ExistingRow>>> {
    let mut statement = match conn.prepare_cached(SELECT_EXISTING) {
        Ok(statement) => statement,
        Err(error) if is_missing_table(&error) => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut rows = statement.query([thread_id])?;
    let mut by_id = HashMap::new();
    // 普通保存绝大多数行没有变化，复用比较缓冲，不为每一行都分配一个新字符串。
    let mut encoded = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(1)?;
        let old = row
            .get_ref(2)?
            .as_str()
            .map_err(|_| rusqlite::Error::InvalidQuery)?;
        let mut replacement = None;
        if let Some(segment) = incoming.get(id.as_str()) {
            encoded.clear();
            serde_json::to_writer(&mut encoded, segment).map_err(json_error)?;
            if encoded.as_slice() != old.as_bytes() {
                let bytes = std::mem::take(&mut encoded);
                replacement =
                    Some(String::from_utf8(bytes).map_err(|_| rusqlite::Error::InvalidQuery)?);
            }
        }
        let existing = ExistingRow {
            ord: row.get(0)?,
            changed: replacement.is_some(),
            replacement,
        };
        if id.is_empty() || by_id.insert(id, existing).is_some() {
            return Ok(None);
        }
    }
    Ok((!by_id.is_empty()).then_some(by_id))
}

/// 按新数组顺序决定哪些现有行原样保留，并给其余的段分配 `ord`。
#[derive(Default)]
struct Planner {
    last_kept: Option<i64>,
    pending: Vec<(Value, String)>,
    kept_ords: HashSet<i64>,
    rows: Vec<PlannedRow>,
    upserts: Vec<Value>,
}

impl Planner {
    /// 保留 `ord` 这一行后，前面待写的段能否都排进它与上一保留行之间的空位。
    /// 第一保留行之前从 0 排起：`ord` 不取负数（分页游标与兜底段 id 按非负下标解析，
    /// 见 `recall::conversation_page`）。
    fn fits(&self, ord: i64) -> bool {
        let needed = i64::try_from(self.pending.len()).unwrap_or(i64::MAX);
        let lowest_free = self.last_kept.map_or(0, |last| last.saturating_add(1));
        ord.saturating_sub(lowest_free) >= needed
    }

    fn flush_pending(&mut self, first_ord: i64) {
        for (offset, (segment, content)) in (0_i64..).zip(self.pending.drain(..)) {
            self.rows.push(PlannedRow {
                ord: first_ord + offset,
                content,
            });
            self.upserts.push(segment);
        }
    }

    fn keep(&mut self, ord: i64) {
        self.flush_pending(self.last_kept.map_or(0, |last| last + 1));
        self.last_kept = Some(ord);
        self.kept_ords.insert(ord);
    }

    fn finish(
        mut self,
        existing: &HashMap<String, ExistingRow>,
        incoming: &HashMap<&str, &Value>,
    ) -> SegmentWritePlan {
        self.flush_pending(self.last_kept.map_or(0, |last| last + 1));
        let mut delete_ords: Vec<i64> = existing
            .values()
            .map(|row| row.ord)
            .filter(|ord| !self.kept_ords.contains(ord))
            .collect();
        delete_ords.sort_unstable();
        let mut removed_ids: Vec<String> = existing
            .keys()
            .filter(|id| !incoming.contains_key(id.as_str()))
            .cloned()
            .collect();
        removed_ids.sort_unstable();
        SegmentWritePlan {
            delete_ords,
            rows: self.rows,
            upserts: self.upserts,
            removed_ids,
        }
    }
}

/// 生成差量写计划；不能按 id 精确差量时返回 `None`，调用方整段重写。
#[cfg(test)]
pub fn plan(
    conn: &Connection,
    thread_id: &str,
    data: &str,
) -> rusqlite::Result<Option<SegmentWritePlan>> {
    let Ok(segments) = serde_json::from_str::<Vec<Value>>(data) else {
        return Ok(None);
    };
    plan_segments(conn, thread_id, &segments)
}

/// GUI 已校验数组时直接借用；不为计数、差量与索引自检分别解析相同的整包。
pub fn plan_segments(
    conn: &Connection,
    thread_id: &str,
    segments: &[Value],
) -> rusqlite::Result<Option<SegmentWritePlan>> {
    let mut incoming = HashMap::with_capacity(segments.len());
    for segment in segments {
        let id = seg_id(segment);
        if id.is_empty() || incoming.insert(id, segment).is_some() {
            return Ok(None);
        }
    }
    if has_legacy(conn, thread_id)? {
        return Ok(None);
    }
    let Some(mut existing) = existing_rows(conn, thread_id, &incoming)? else {
        return Ok(None);
    };
    let mut planner = Planner::default();
    for segment in segments {
        let row = existing.get_mut(seg_id(segment));
        if let Some(old) = row.as_deref().filter(|r| !r.changed && planner.fits(r.ord)) {
            planner.keep(old.ord);
            continue;
        }
        let content = match row.and_then(|r| r.replacement.take()) {
            Some(content) => content,
            None => serde_json::to_string(segment).map_err(json_error)?,
        };
        planner.pending.push((segment.clone(), content));
    }
    Ok(Some(planner.finish(&existing, &incoming)))
}

#[cfg(test)]
#[path = "thread_content_diff_tests.rs"]
mod tests;
