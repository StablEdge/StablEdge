//! Direct lookup, not a continuation of the tail page. Keep tied keys in original ord order.
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::VecDeque;

use super::{legacy_storage, thread_content, MAX_BYTES};

const SIDE_ROWS: usize = 24;
const TARGET: &str = "SELECT seq_no, created_at_ms, ord, content_json FROM segment_row
    WHERE thread_id = ?1 AND seg_id = ?2 ORDER BY seq_no, created_at_ms, ord LIMIT 1";
// 系统通知中的方案卡使用 plan:<plan_id> 虚拟锚点。普通段始终走 seg_id 索引。
const PLAN: &str = "SELECT seq_no, created_at_ms, ord, content_json FROM segment_row
    WHERE thread_id = ?1 AND json_extract(content_json, '$.segType') = 'plan'
    AND json_extract(content_json, '$.metadata.plan.plan_id') = ?2
    ORDER BY seq_no, created_at_ms, ord LIMIT 1";
const BEFORE: &str = "SELECT seq_no, created_at_ms, ord, content_json, seg_id FROM segment_row
    WHERE thread_id = ?1 AND (seq_no, created_at_ms, ord) < (?2, ?3, ?4)
    ORDER BY seq_no DESC, created_at_ms DESC, ord DESC LIMIT ?5";
const AFTER: &str = "SELECT seq_no, created_at_ms, ord, content_json, seg_id FROM segment_row
    WHERE thread_id = ?1 AND (seq_no, created_at_ms, ord) > (?2, ?3, ?4)
    ORDER BY seq_no, created_at_ms, ord LIMIT ?5";

#[derive(Clone, Copy, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AnchorKey {
    pub seq_no: i64,
    pub created_at: i64,
    pub ord: i64,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadAnchorWindow {
    pub segments_json: String,
    pub revision: i64,
    pub legacy: bool,
    pub found: bool,
    pub first: Option<AnchorKey>,
    pub last: Option<AnchorKey>,
    pub has_before: bool,
    pub has_after: bool,
    pub before_id: Option<String>,
    pub after_id: Option<String>,
}

fn key(row: &Row<'_>) -> rusqlite::Result<Option<AnchorKey>> {
    let Some(seq_no) = row.get::<_, Option<i64>>(0)? else {
        return Ok(None);
    };
    let Some(created_at) = row.get::<_, Option<i64>>(1)? else {
        return Ok(None);
    };
    Ok(Some(AnchorKey {
        seq_no,
        created_at,
        ord: row.get(2)?,
    }))
}

pub(super) fn read_window(
    db: &Connection,
    id: &str,
    target: &str,
) -> rusqlite::Result<ThreadAnchorWindow> {
    let tx = db.unchecked_transaction()?;
    let mut result = ThreadAnchorWindow {
        revision: thread_content::revision(&tx, id)?,
        segments_json: "[]".to_owned(),
        legacy: false,
        found: false,
        first: None,
        last: None,
        has_before: false,
        has_after: false,
        before_id: None,
        after_id: None,
    };
    let lookup = |sql: &str, value: &str| {
        tx.query_row(sql, params![id, value], |row| {
            Ok((key(row)?, row.get::<_, String>(3)?))
        })
        .optional()
    };
    let mut hit = lookup(TARGET, target)?;
    if hit.is_none() {
        if let Some(plan_id) = target.strip_prefix("plan:").filter(|id| !id.is_empty()) {
            hit = lookup(PLAN, plan_id)?;
        }
    }
    match hit {
        None => result.legacy = legacy_storage(&tx, id)?,
        Some((None, _)) => result.legacy = true,
        Some((Some(at), body)) => {
            result.first = Some(at);
            result.last = Some(at);
            result.found = true;
            neighbors(&tx, id, at, body, &mut result)?;
        }
    }
    tx.commit()?;
    Ok(result)
}

fn neighbors(
    tx: &Connection,
    id: &str,
    at: AnchorKey,
    body: String,
    result: &mut ThreadAnchorWindow,
) -> rusqlite::Result<()> {
    let mut remaining = MAX_BYTES.saturating_sub(body.len() + 2);
    let mut parts = VecDeque::from([body]);
    let mut left = tx.prepare_cached(BEFORE)?;
    let mut right = tx.prepare_cached(AFTER)?;
    // 多看一行，仅带回紧邻的段 id。目标自身超预算时亦可前进，不再以同一段反复定位。
    let bindings = params![id, at.seq_no, at.created_at, at.ord, SIDE_ROWS + 1];
    let mut sides = [Some(left.query(bindings)?), Some(right.query(bindings)?)];
    let mut edges: [Option<String>; 2] = [None, None];
    for distance in 0..=SIDE_ROWS {
        if sides.iter().all(Option::is_none) {
            break;
        }
        for (side, cursor) in sides.iter_mut().enumerate() {
            let Some(rows) = cursor else { continue };
            let Some(row) = rows.next()? else {
                *cursor = None;
                continue;
            };
            if distance == SIDE_ROWS || remaining == 0 {
                edges[side] = Some(row.get(4)?);
                *cursor = None;
                continue;
            }
            let text = row
                .get_ref(3)?
                .as_str()
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            // 近邻塞不下，不能跳过它再拿更远的段冒充连续窗口。
            if text.len() + 1 > remaining {
                edges[side] = Some(row.get(4)?);
                *cursor = None;
                continue;
            }
            remaining -= text.len() + 1;
            if side == 0 {
                result.first = key(row)?;
                parts.push_front(text.to_owned());
            } else {
                result.last = key(row)?;
                parts.push_back(text.to_owned());
            }
        }
    }
    let mut out =
        String::with_capacity(MAX_BYTES.saturating_sub(remaining).max(parts[0].len() + 2));
    out.push('[');
    for (index, part) in parts.into_iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(&part);
    }
    out.push(']');
    let [before, after] = edges;
    result.has_before = before.is_some();
    result.has_after = after.is_some();
    result.before_id = before.filter(|id| !id.is_empty());
    result.after_id = after.filter(|id| !id.is_empty());
    result.segments_json = out;
    Ok(())
}
