//! 渠道对话正文的按段写入（撤回锁库修复 R3）。
//!
//! 入站与整轮重写原先都是"读出整条对话 → 在内存里并好 → 整段保存"：上万段的渠道对话每来
//! 一句话、每长一截回复都要把整条正文读出再写回，撞锁即失败。这里只写本次涉及的段：
//! - 入站：追加一段，序号接在库里最大序号之后。
//! - 整轮重写：只取本轮（含轮中送达派生的 `-steer-N` / `-run-N` 回合）已有的段，正文变了的
//!   按 id 改写、新段追加、本轮已经没有的段删除；其余轮次一行不碰。
//!
//! 写入走增量保存 [`thread_db::patch_messages_retrying`]：同一个 IMMEDIATE 事务里校验正文版本、
//! 写正文、更新检索索引，撞锁按 `storage::db::busy` 退避重试。版本被别的写入抢先推进
//! （`Conflict`）时重读再算，最多 [`CONFLICT_ATTEMPTS`] 次；对话还不存在、仍是旧格式、有缺 id
//! 或重复 id 的段（`Refused`），或者算出的新段 id 撞上别的轮次的段时，退回原来的整段保存
//! （同样带撞锁重试），结果与改动前一致。

use std::collections::HashSet;

use rusqlite::{params, Connection};
use serde_json::Value;

use super::channel_midround::belongs_to_turn;
use super::channel_segments::{merge_turn, segment, turn_values, TurnSegment};
use super::thread_db::{self, PatchOutcome};
use super::types::thread_err;
use crate::commands::error::SerializableError;
use crate::storage::db::thread_content;

/// 版本冲突后重读重算的总次数；用尽退回整段保存。
const CONFLICT_ATTEMPTS: usize = 3;

const SQL_MAX_SEQ: &str = "SELECT MAX(seq_no) FROM segment_row WHERE thread_id = ?1";
/// 按存放顺序列出每行的段 id、序号、文本型 turnId；turnId 以本轮 id 开头的行再带上正文
/// （只有这些行可能属于本轮，其余行不取正文）。
const SQL_TURN_SCAN: &str =
    "SELECT seg_id, seq_no, turn, CASE WHEN substr(turn, 1, length(?2)) = ?2
         THEN content_json END
     FROM (SELECT ord, seg_id, seq_no, content_json,
                  CASE WHEN json_type(content_json, '$.turnId') = 'text'
                       THEN json_extract(content_json, '$.turnId') END AS turn
           FROM segment_row WHERE thread_id = ?1)
     ORDER BY ord";

const STEP_READ: &str = "channel_thread.read_segments";
const STEP_LOAD: &str = "channel_thread.load_messages";
const STEP_ENCODE: &str = "channel_thread.encode";
const STEP_SAVE: &str = "channel_thread.save_messages";

/// 一次按段写入：改写 / 追加的段与删除的段 id。算不出时计划返回 `None`，退回整段保存。
struct SegmentPatch {
    upserts: Vec<Value>,
    removed_ids: Vec<String>,
}

/// 记下对面说的一句话（入站或其他单段追加）。
pub(super) fn append_segment(
    conn: &Connection,
    thread_id: &str,
    role: &str,
    seg_type: &str,
    content: &str,
) -> Result<(), SerializableError> {
    append_with(conn, thread_id, role, seg_type, content, None).map(|_| ())
}

/// 同 [`append_segment`]，可带段 `metadata`（宿主投递轮的系统来源段）；返回实际写入的段 id。
pub(super) fn append_with(
    conn: &Connection,
    thread_id: &str,
    role: &str,
    seg_type: &str,
    content: &str,
    metadata: Option<&Value>,
) -> Result<String, SerializableError> {
    // 按段写与整段保存算出的序号可能不同：记下最后一次真正拼出的段 id。
    let written = std::cell::RefCell::new(String::new());
    let build = |seq: i64| {
        let mut value = segment(thread_id, seq, role, seg_type, content);
        if let (Some(meta), Some(map)) = (metadata, value.as_object_mut()) {
            map.insert("metadata".to_owned(), meta.clone());
        }
        *written.borrow_mut() = format!("seg-{thread_id}-{seq}");
        value
    };
    let plan = |conn: &Connection| -> rusqlite::Result<Option<SegmentPatch>> {
        let max_seq: Option<i64> = conn.query_row(SQL_MAX_SEQ, [thread_id], |row| row.get(0))?;
        Ok(Some(SegmentPatch {
            upserts: vec![build(max_seq.unwrap_or(0) + 1)],
            removed_ids: Vec::new(),
        }))
    };
    let merge_all = |mut segments: Vec<Value>| {
        let next_seq = segments
            .iter()
            .filter_map(|segment| segment.get("seqNo").and_then(Value::as_i64))
            .max()
            .unwrap_or(0)
            + 1;
        segments.push(build(next_seq));
        segments
    };
    write_by_segment(conn, thread_id, plan, merge_all)?;
    Ok(written.take())
}

/// 用当前已知的内容重写这一轮（与 [`merge_turn`] 并回整条对话的结果相同）。
pub(super) fn replace_turn(
    conn: &Connection,
    thread_id: &str,
    turn_id: &str,
    segments: &[TurnSegment],
) -> Result<(), SerializableError> {
    let plan = |conn: &Connection| turn_patch(conn, thread_id, turn_id, segments);
    let merge_all = |existing: Vec<Value>| merge_turn(existing, thread_id, turn_id, segments);
    write_by_segment(conn, thread_id, plan, merge_all)
}

/// 整条对话按存放顺序的段 id；属于本轮的段带上正文。另记其余段的最大序号。
#[derive(Default)]
struct TurnScan {
    rows: Vec<(String, Option<String>)>,
    other_max_seq: Option<i64>,
}

fn scan_turn(conn: &Connection, thread_id: &str, turn_id: &str) -> rusqlite::Result<TurnScan> {
    let mut statement = conn.prepare_cached(SQL_TURN_SCAN)?;
    let mut rows = statement.query(params![thread_id, turn_id])?;
    let mut scan = TurnScan::default();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let turn: Option<String> = row.get(2)?;
        let content: Option<String> = row.get(3)?;
        let in_turn = turn
            .as_deref()
            .is_some_and(|turn| belongs_to_turn(turn, turn_id));
        if in_turn {
            scan.rows.push((id, content));
        } else {
            let seq: Option<i64> = row.get(1)?;
            scan.other_max_seq = scan.other_max_seq.max(seq);
            scan.rows.push((id, None));
        }
    }
    Ok(scan)
}

fn turn_patch(
    conn: &Connection,
    thread_id: &str,
    turn_id: &str,
    segments: &[TurnSegment],
) -> rusqlite::Result<Option<SegmentPatch>> {
    let scan = scan_turn(conn, thread_id, turn_id)?;
    // 一行逐段行都没有：空对话或旧格式，整段保存（空对话整段保存也只是几行）。
    if scan.rows.is_empty() {
        return Ok(None);
    }
    let fresh = turn_values(
        thread_id,
        turn_id,
        scan.other_max_seq.unwrap_or(0),
        segments,
    );
    let fresh_ids: Vec<&str> = fresh
        .iter()
        .filter_map(|value| value.get("id").and_then(Value::as_str))
        .collect();
    let turn_rows: Vec<(&str, &str)> = scan
        .rows
        .iter()
        .filter_map(|(id, content)| Some((id.as_str(), content.as_deref()?)))
        .collect();
    if !keeps_merge_order(&scan.rows, &fresh_ids) {
        return Ok(None);
    }
    let removed_ids = turn_rows
        .iter()
        .filter(|(id, _)| !fresh_ids.contains(id))
        .map(|(id, _)| (*id).to_owned())
        .collect();
    let mut upserts = Vec::with_capacity(fresh.len());
    for value in fresh {
        let id = value.get("id").and_then(Value::as_str).unwrap_or_default();
        let encoded = serde_json::to_string(&value).map_err(json_error)?;
        let unchanged = turn_rows
            .iter()
            .any(|(row_id, content)| *row_id == id && *content == encoded);
        if !unchanged {
            upserts.push(value);
        }
    }
    Ok(Some(SegmentPatch {
        upserts,
        removed_ids,
    }))
}

/// 按段写完后的顺序是否与 [`merge_turn`] 的结果一致。
///
/// 增量保存改写的段留在原位、新段追加在末尾、删的段直接拿掉，所以写完是"原顺序去掉本轮
/// 不再有的段，再接上本轮新出现的段"；`merge_turn` 是"其余轮次原顺序，再接上本轮全部段"。
/// 本轮之后又插进别的段、或新段 id 撞上别的轮次的段（按 id 改写会改错行）时两者不同，交给
/// 整段保存。
fn keeps_merge_order(rows: &[(String, Option<String>)], fresh_ids: &[&str]) -> bool {
    let turn_ids: HashSet<&str> = rows
        .iter()
        .filter(|(_, content)| content.is_some())
        .map(|(id, _)| id.as_str())
        .collect();
    let other_ids: HashSet<&str> = rows
        .iter()
        .filter(|(_, content)| content.is_none())
        .map(|(id, _)| id.as_str())
        .collect();
    if fresh_ids.iter().any(|id| other_ids.contains(id)) {
        return false;
    }
    let patched = rows
        .iter()
        .map(|(id, content)| (id.as_str(), content.is_some()))
        .filter(|(id, in_turn)| !in_turn || fresh_ids.contains(id))
        .map(|(id, _)| id)
        .chain(
            fresh_ids
                .iter()
                .copied()
                .filter(|id| !turn_ids.contains(id)),
        );
    let merged = rows
        .iter()
        .filter(|(_, content)| content.is_none())
        .map(|(id, _)| id.as_str())
        .chain(fresh_ids.iter().copied());
    patched.eq(merged)
}

fn json_error(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
}

/// 先按段写；没法按段写或版本反复冲突时退回整段保存。
fn write_by_segment(
    conn: &Connection,
    thread_id: &str,
    plan: impl Fn(&Connection) -> rusqlite::Result<Option<SegmentPatch>>,
    merge_all: impl FnOnce(Vec<Value>) -> Vec<Value>,
) -> Result<(), SerializableError> {
    for _ in 0..CONFLICT_ATTEMPTS {
        // 先取版本再算改动：算的期间有别的写入，增量保存校验版本时会报冲突，不会写进旧算的结果。
        let revision =
            thread_content::revision(conn, thread_id).map_err(|e| thread_err(STEP_READ, e))?;
        let Some(patch) = plan(conn).map_err(|e| thread_err(STEP_READ, e))? else {
            break;
        };
        // 本轮正文一点没变（重写时内容还没长）：不抢写锁。对话还不存在时版本为 0，照常走下去建行。
        if revision > 0 && patch.upserts.is_empty() && patch.removed_ids.is_empty() {
            return Ok(());
        }
        let outcome = thread_db::patch_messages_retrying(
            conn,
            thread_id,
            &patch.upserts,
            &patch.removed_ids,
            revision,
        )
        .map_err(thread_db::patch_error)?;
        match outcome {
            PatchOutcome::Saved(_) => return Ok(()),
            PatchOutcome::Conflict => continue,
            PatchOutcome::Refused(_) => break,
        }
    }
    save_whole(conn, thread_id, merge_all)
}

/// 改动前的写法：读出整条对话、并好、整段保存（保存本身已是按段 id 差量写，见
/// `storage::db::thread_content_diff`）。
fn save_whole(
    conn: &Connection,
    thread_id: &str,
    merge_all: impl FnOnce(Vec<Value>) -> Vec<Value>,
) -> Result<(), SerializableError> {
    let raw = thread_db::load_messages(conn, thread_id).map_err(|e| thread_err(STEP_LOAD, e))?;
    let existing: Vec<Value> = serde_json::from_str(&raw).unwrap_or_default();
    let merged = merge_all(existing);
    let encoded = serde_json::to_string(&merged).map_err(|e| thread_err(STEP_ENCODE, e))?;
    let count = i64::try_from(merged.len()).unwrap_or(i64::MAX);
    thread_db::save_messages_retrying(conn, thread_id, &encoded, count, None)
        .map(|_| ())
        .map_err(|e| thread_err(STEP_SAVE, e))
}

#[cfg(test)]
#[path = "channel_turn_write_tests.rs"]
mod tests;
