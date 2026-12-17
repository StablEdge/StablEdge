//! 落库段 → 导出条目（前端 `collectSegments.ts`）。按 seqNo 全量遍历，用户段各成一条，其余段按
//! turnId 归并成助手回合；摘要段只在原文已被清理时输出正文。

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use super::constants::{
    COMPACTED_ORIGINAL_MIN_RATIO, EXPORTED_METADATA_KEYS, ORIGINAL_SEG_TYPES, SKIPPED_SEG_TYPES,
    SUBAGENT_TOOL_NAME,
};

const SEG_USER: &str = "user";
const SEG_SUMMARY: &str = "summary";
const SEG_TOOL_CALL: &str = "tool_call";
const SEG_TOOL_RESULT: &str = "tool_result";
const SEG_ASSISTANT_FINAL: &str = "assistant_final";
const SEG_WORKER_GROUP: &str = "worker_group";

/// 白名单投影后的段：只留界面展示用的字段与 `EXPORTED_METADATA_KEYS` 里的 metadata。
#[derive(Debug)]
pub(super) struct Seg {
    pub turn_id: String,
    pub seq_no: f64,
    pub created_at: f64,
    pub seg_type: String,
    pub content: String,
    /// 空串按没有算（同前端的真值判断）。
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    pub metadata: Map<String, Value>,
}

impl Seg {
    pub(super) fn meta(&self, key: &str) -> Option<&Value> {
        self.metadata.get(key).filter(|value| !value.is_null())
    }

    fn hidden(&self) -> bool {
        self.metadata.get("hidden") == Some(&Value::Bool(true))
    }
}

pub(super) enum AssistantItem<'a> {
    Segment(&'a Seg),
    Tool {
        call: Option<&'a Seg>,
        result: Option<&'a Seg>,
    },
}

pub(super) enum ExportItem<'a> {
    User(&'a Seg),
    Assistant(Vec<AssistantItem<'a>>),
    Compact {
        segment: &'a Seg,
        original_missing: bool,
    },
}

fn non_empty_str(raw: &Value, key: &str) -> Option<String> {
    raw.get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

/// 正向白名单投影（前端 `projectForExport`）。
pub(super) fn project_for_export(raw: &Value) -> Seg {
    let source = raw.get("metadata").and_then(Value::as_object);
    let metadata = EXPORTED_METADATA_KEYS
        .iter()
        .filter_map(|key| {
            let value = source?.get(*key)?;
            Some(((*key).to_owned(), value.clone()))
        })
        .collect();
    Seg {
        turn_id: raw
            .get("turnId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        seq_no: raw.get("seqNo").and_then(Value::as_f64).unwrap_or_default(),
        created_at: raw
            .get("createdAt")
            .and_then(Value::as_f64)
            .unwrap_or_default(),
        seg_type: raw
            .get("segType")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        content: raw
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        tool_call_id: non_empty_str(raw, "toolCallId"),
        tool_name: non_empty_str(raw, "toolName"),
        metadata,
    }
}

/// 按 seqNo、再按 createdAt 稳定排序，去掉仍在流式中的回合，再做白名单投影。
pub(super) fn prepare_segments(raw: &[Value], exclude_turn_id: Option<&str>) -> Vec<Seg> {
    let mut segments: Vec<Seg> = raw
        .iter()
        .map(project_for_export)
        .filter(|seg| exclude_turn_id.is_none_or(|turn| turn.is_empty() || seg.turn_id != turn))
        .collect();
    segments.sort_by(|a, b| {
        a.seq_no
            .total_cmp(&b.seq_no)
            .then(a.created_at.total_cmp(&b.created_at))
    });
    segments
}

fn number_of(seg: &Seg, key: &str) -> Option<f64> {
    seg.meta(key).and_then(Value::as_f64)
}

/// 摘要覆盖的原始段是否已不在库里（被清理过）。
pub(super) fn is_compact_original_missing(summary: &Seg, all: &[Seg]) -> bool {
    let cut = number_of(summary, "coversThroughSeqNo").unwrap_or(summary.seq_no);
    let originals = all
        .iter()
        .filter(|seg| {
            seg.seq_no <= cut
                && seg.seg_type != SEG_SUMMARY
                && ORIGINAL_SEG_TYPES.contains(&seg.seg_type.as_str())
        })
        .count();
    if originals == 0 {
        return true;
    }
    let compacted = number_of(summary, "messagesCompacted").unwrap_or_default();
    (originals as f64) < compacted * COMPACTED_ORIGINAL_MIN_RATIO
}

pub(super) fn collect_export_items(segments: &[Seg]) -> Vec<ExportItem<'_>> {
    let worker_turns: HashSet<&str> = segments
        .iter()
        .filter(|seg| seg.seg_type == SEG_WORKER_GROUP)
        .map(|seg| seg.turn_id.as_str())
        .collect();
    let mut results_by_call_id: HashMap<&str, usize> = HashMap::new();
    for (index, seg) in segments.iter().enumerate() {
        if let (true, Some(id)) = (seg.seg_type == SEG_TOOL_RESULT, seg.tool_call_id.as_deref()) {
            results_by_call_id.entry(id).or_insert(index);
        }
    }
    // 隐藏工具（如 ask_user）的结果未必带 hidden 标记，按调用 id 一起跳过。
    let hidden_call_ids: HashSet<&str> = segments
        .iter()
        .filter(|seg| seg.seg_type == SEG_TOOL_CALL && seg.hidden())
        .filter_map(|seg| seg.tool_call_id.as_deref())
        .collect();
    let mut paired_results: HashSet<usize> = HashSet::new();
    let mut items: Vec<ExportItem<'_>> = Vec::new();
    // 正在归并的助手回合：回合换了、或遇到用户 / 摘要段时收进 `items`。
    let mut current: Option<(&str, Vec<AssistantItem<'_>>)> = None;

    for (index, seg) in segments.iter().enumerate() {
        if SKIPPED_SEG_TYPES.contains(&seg.seg_type.as_str()) || seg.hidden() {
            continue;
        }
        if seg
            .tool_call_id
            .as_deref()
            .is_some_and(|id| hidden_call_ids.contains(id))
        {
            continue;
        }
        if seg.seg_type == SEG_USER {
            flush(&mut items, current.take());
            items.push(ExportItem::User(seg));
            continue;
        }
        if seg.seg_type == SEG_SUMMARY {
            flush(&mut items, current.take());
            let original_missing = is_compact_original_missing(seg, segments);
            items.push(ExportItem::Compact {
                segment: seg,
                original_missing,
            });
            continue;
        }
        if seg.tool_name.as_deref() == Some(SUBAGENT_TOOL_NAME)
            && worker_turns.contains(seg.turn_id.as_str())
        {
            continue;
        }
        let item = if seg.seg_type == SEG_TOOL_CALL {
            let result = seg
                .tool_call_id
                .as_deref()
                .and_then(|id| results_by_call_id.get(id).copied());
            if let Some(result) = result {
                paired_results.insert(result);
            }
            AssistantItem::Tool {
                call: Some(seg),
                result: result.map(|result| &segments[result]),
            }
        } else if seg.seg_type == SEG_TOOL_RESULT {
            if paired_results.contains(&index) {
                continue;
            }
            AssistantItem::Tool {
                call: None,
                result: Some(seg),
            }
        } else if seg.seg_type == SEG_ASSISTANT_FINAL
            && super::safe::js_trim(&seg.content).is_empty()
        {
            continue;
        } else {
            AssistantItem::Segment(seg)
        };
        let same_turn = current
            .as_ref()
            .is_some_and(|(turn, _)| *turn == seg.turn_id);
        if !same_turn {
            flush(&mut items, current.take());
            current = Some((seg.turn_id.as_str(), Vec::new()));
        }
        if let Some((_, parts)) = current.as_mut() {
            parts.push(item);
        }
    }
    flush(&mut items, current);
    items
}

/// 收起正在归并的助手回合（空回合不收）。
fn flush<'a>(items: &mut Vec<ExportItem<'a>>, current: Option<(&'a str, Vec<AssistantItem<'a>>)>) {
    if let Some((_, parts)) = current.filter(|(_, parts)| !parts.is_empty()) {
        items.push(ExportItem::Assistant(parts));
    }
}
