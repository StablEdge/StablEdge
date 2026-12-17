//! `conversation.outline` / `conversation.turns`（§6.26）的参数与按游标取页（纯函数，便于单测）。
use std::ops::Range;

use serde_json::Value;

use super::headless::ack::{code, Fail};
use crate::commands::storage::turn_pages_read::TurnStart;

/// 目录每页、正文每批的上限（缺省见 `FEATURES.turn_pages_limits`）。
pub(super) const OUTLINE_MAX: usize = 50;
pub(super) const TURNS_MAX: usize = 10;

mod msg {
    pub const NO_ID: &str = "conversation_id is required";
    pub const BAD_LIMIT: &str = "limit must be a positive integer";
    pub const BAD_SEQ: &str = "before_seq / after_seq must be integers";
    pub const BAD_TURN: &str = "turn_id must be a non-empty string";
    pub const ONE_ANCHOR: &str = "give at most one of before_seq, after_seq, turn_id";
}

fn bad(message: &str) -> Fail {
    Fail::new(code::BAD_REQUEST, message)
}

fn conversation_id(body: &Value) -> Result<String, Fail> {
    body.get("conversation_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| bad(msg::NO_ID))
}

/// 可省的整数字段：没有或 `null` 为 `None`，给了就得是整数。
fn optional_int(body: &Value, key: &str) -> Result<Option<i64>, Fail> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_i64().map(Some).ok_or_else(|| bad(msg::BAD_SEQ)),
    }
}

fn limit(body: &Value, default: usize, max: usize) -> Result<usize, Fail> {
    match body.get("limit") {
        None | Some(Value::Null) => Ok(default),
        Some(value) => value
            .as_u64()
            .filter(|limit| *limit > 0)
            .map(|limit| (limit as usize).min(max))
            .ok_or_else(|| bad(msg::BAD_LIMIT)),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct OutlineArgs {
    pub conversation_id: String,
    pub before_seq: Option<i64>,
    pub limit: usize,
}

impl OutlineArgs {
    pub(super) fn parse(body: &Value, default: usize) -> Result<Self, Fail> {
        Ok(Self {
            conversation_id: conversation_id(body)?,
            before_seq: optional_int(body, "before_seq")?,
            limit: limit(body, default, OUTLINE_MAX)?,
        })
    }
}

/// `conversation.turns` 的定位：最新 / 更早 / 更晚 / 单取一轮。
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Anchor {
    Latest,
    Before(i64),
    After(i64),
    Turn(String),
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct TurnsArgs {
    pub conversation_id: String,
    pub pick: Anchor,
    pub limit: usize,
}

impl TurnsArgs {
    pub(super) fn parse(body: &Value, default: usize) -> Result<Self, Fail> {
        let before = optional_int(body, "before_seq")?;
        let after = optional_int(body, "after_seq")?;
        let turn = match body.get("turn_id") {
            None | Some(Value::Null) => None,
            Some(value) => Some(
                value
                    .as_str()
                    .filter(|id| !id.trim().is_empty())
                    .ok_or_else(|| bad(msg::BAD_TURN))?
                    .to_owned(),
            ),
        };
        let pick = match (before, after, turn) {
            (None, None, None) => Anchor::Latest,
            (Some(seq), None, None) => Anchor::Before(seq),
            (None, Some(seq), None) => Anchor::After(seq),
            (None, None, Some(id)) => Anchor::Turn(id),
            _ => return Err(bad(msg::ONE_ANCHOR)),
        };
        Ok(Self {
            conversation_id: conversation_id(body)?,
            pick,
            limit: limit(body, default, TURNS_MAX)?,
        })
    }
}

/// 取中的轮（`starts` 的下标区间）与装预算时的方向：往后补齐时先装早的，其余先装新的。
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Pick {
    pub range: Range<usize>,
    pub oldest_first: bool,
}

/// 按定位取轮；`turn_id` 不存在为 `None`。
pub(super) fn turn_pick(starts: &[TurnStart], anchor: &Anchor, limit: usize) -> Option<Pick> {
    let newest = |end: usize| Pick {
        range: end.saturating_sub(limit)..end,
        oldest_first: false,
    };
    match anchor {
        Anchor::Latest => Some(newest(starts.len())),
        Anchor::Before(seq) => Some(newest(starts.partition_point(|s| s.seq < *seq))),
        Anchor::After(seq) => {
            let begin = starts.partition_point(|s| s.seq <= *seq);
            Some(Pick {
                range: begin..(begin + limit).min(starts.len()),
                oldest_first: true,
            })
        }
        Anchor::Turn(id) => starts
            .iter()
            .position(|start| &start.turn_id == id)
            .map(|index| Pick {
                range: index..index + 1,
                oldest_first: false,
            }),
    }
}

/// 目录一页：`before_seq` 之前（不含）的最近 `limit` 条，升序；返回 (区间, 更早还有没有)。
pub(super) fn outline_page(
    starts: &[TurnStart],
    before_seq: Option<i64>,
    limit: usize,
) -> (Range<usize>, bool) {
    let end = before_seq.map_or(starts.len(), |seq| starts.partition_point(|s| s.seq < seq));
    let begin = end.saturating_sub(limit);
    (begin..end, begin > 0)
}
