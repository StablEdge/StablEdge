//! 渠道 / 纯终端对话发给 sidecar 的 history：从库里的段重建，口径照图形版
//! `src/stores/historyAssembly.ts`：
//! - 项的形状 `{type, role, content, anchor_seq?}`，`anchor_seq` 是该项首段的 seqNo，sidecar 的
//!   后台压缩按它回报切点；
//! - 有摘要段就从最新一条切起：前缀是交接前缀加摘要正文（再加附件说明），切点之后的段原样保留，
//!   补发的 head 放回压缩时的位置。
//!
//! 只取「人说的」和「最终回复」两类，思考与工具调用不进历史（渠道历史一向如此）。纯函数，不碰库。

use serde_json::{json, Value};

use super::channel_midround;
use super::channel_segments::{META_COVERS_THROUGH_SEQ_NO, ROLE_USER, SEG_SUMMARY};
use crate::confirm_cards::SUMMARY_HANDOFF_PREFIX;

const SEG_USER: &str = "user";
const SEG_FINAL: &str = "assistant_final";
const ROLE_ASSISTANT: &str = "assistant";
/// sidecar `HistoryItem.type`（LangChain 消息类型名）。
const TYPE_HUMAN: &str = "human";
const TYPE_AI: &str = "ai";
const KEY_ANCHOR_SEQ: &str = "anchor_seq";
const KEY_ACTIVE_SKILLS: &str = "active_skills";
const KEY_DEFINITION_STATE: &str = "definition_state";
/// 摘要段 `metadata` 里的字段（前端 `CompactSummaryMetadata`）。
const META_ATTACHMENTS_TEXT: &str = "attachmentsText";
const META_ACTIVE_SKILLS: &str = "activeSkills";
const META_REISSUE_HEAD: &str = "reissueHead";
const META_REISSUE_DEFINITION_STATE: &str = "reissueDefinitionState";
/// 交给云端的标记段（导出规范：空 content 的 user 段）：只供界面渲染，同桌面 historyAssembly 不发给模型。
const META_CLOUD_HANDOFF_MARKER: &str = "cloudHandoffMarker";

/// 发一轮要带的上下文：history，和这条对话当前的缓存阶段（sidecar 提交缓存边界时由宿主记下）。
#[derive(Default)]
pub(crate) struct ThreadHistory {
    pub(crate) items: Vec<Value>,
    pub(crate) cache_epoch: u64,
}

impl ThreadHistory {
    /// `raw` 是库里整条对话的段数组 JSON；解析不了按空对话算。
    pub(crate) fn from_raw(raw: &str, cache_epoch: u64, max_items: usize, chars: usize) -> Self {
        let segments: Vec<Value> = serde_json::from_str(raw).unwrap_or_default();
        Self {
            items: history_from_segments(&segments, max_items, chars),
            cache_epoch,
        }
    }
}

/// 段数组 → history 数组。`max_items` 只裁切点之后的项（从旧的一头裁），摘要前缀不裁；
/// `max_item_chars` 只截每条发言，摘要正文不截（sidecar 按这条消息的全文算上下文周期的锚点）。
pub(crate) fn history_from_segments(
    segments: &[Value],
    max_items: usize,
    max_item_chars: usize,
) -> Vec<Value> {
    let summary = latest_summary(segments);
    let cut = summary.and_then(|(_, summary)| covers_through(summary).or_else(|| seq_of(summary)));
    let mut items: Vec<Value> = segments
        .iter()
        .enumerate()
        .filter(|(index, _)| summary.is_none_or(|(at, _)| *index != at))
        .filter(|(_, segment)| after_cut(segment, summary.is_some(), cut))
        .filter_map(|(_, segment)| spoken_item(segment, max_item_chars))
        .collect();
    if items.len() > max_items {
        items.drain(..items.len() - max_items);
    }
    let Some((_, summary)) = summary else {
        return items;
    };
    let mut history = summary_prefix(summary);
    history.extend(with_reissued_head(items, summary));
    history
}

/// 最新一条摘要段；它的正文为空就当没有（同图形版：不往更早的摘要找）。
fn latest_summary(segments: &[Value]) -> Option<(usize, &Value)> {
    let (index, summary) = segments
        .iter()
        .enumerate()
        .rev()
        .find(|(_, segment)| seg_type(segment) == Some(SEG_SUMMARY))?;
    (!text_of(summary).is_empty()).then_some((index, summary))
}

/// 有摘要时只留序号大于切点的段；没有序号的段比不了，同图形版不留。
fn after_cut(segment: &Value, has_summary: bool, cut: Option<i64>) -> bool {
    match (has_summary, cut, seq_of(segment)) {
        (false, _, _) | (true, None, _) => true,
        (true, Some(cut), Some(seq)) => seq > cut,
        (true, Some(_), None) => false,
    }
}

fn spoken_item(segment: &Value, max_item_chars: usize) -> Option<Value> {
    let (kind, role) = match seg_type(segment)? {
        SEG_USER => (TYPE_HUMAN, ROLE_USER),
        SEG_FINAL => (TYPE_AI, ROLE_ASSISTANT),
        _ => return None,
    };
    let marker = meta(segment).and_then(|meta| meta.get(META_CLOUD_HANDOFF_MARKER));
    if marker.and_then(Value::as_bool) == Some(true) {
        return None;
    }
    // 轮中送达段回放模型当时看到的全文（`metadata.modelContent`），与图形版历史重建同口径。
    let content = channel_midround::history_content(segment)?;
    if content.trim().is_empty() {
        return None;
    }
    let content: String = content.chars().take(max_item_chars).collect();
    let mut item = json!({"type": kind, "role": role, "content": content});
    if let Some(seq) = seq_of(segment) {
        item[KEY_ANCHOR_SEQ] = seq.into();
    }
    Some(item)
}

/// 摘要交接项（带压缩时已激活的技能），附件说明不为空时再加一项。都不写 `anchor_seq`：
/// 它们不对应真实的段，不能当后台压缩的切点。
fn summary_prefix(summary: &Value) -> Vec<Value> {
    let mut handoff = json!({
        "type": TYPE_HUMAN,
        "role": ROLE_USER,
        "content": format!("{SUMMARY_HANDOFF_PREFIX}{}", text_of(summary)),
    });
    let skills = active_skills(summary);
    if !skills.is_empty() {
        handoff[KEY_ACTIVE_SKILLS] = json!(skills);
    }
    let mut prefix = vec![handoff];
    let attachments = meta_str(summary, META_ATTACHMENTS_TEXT);
    if !attachments.is_empty() {
        prefix.push(json!({"type": TYPE_HUMAN, "role": ROLE_USER, "content": attachments}));
    }
    prefix
}

/// 压缩后补发的 head 放回原位：插在第一条锚点大于摘要序号的项之前，没有就放末尾。
fn with_reissued_head(mut items: Vec<Value>, summary: &Value) -> Vec<Value> {
    let text = meta_str(summary, META_REISSUE_HEAD);
    if text.is_empty() {
        return items;
    }
    let mut entry = json!({"type": TYPE_HUMAN, "role": ROLE_USER, "content": text});
    if let Some(state) = meta(summary)
        .and_then(|meta| meta.get(META_REISSUE_DEFINITION_STATE))
        .filter(|state| state.is_object())
    {
        entry[KEY_DEFINITION_STATE] = state.clone();
    }
    let summary_seq = seq_of(summary);
    let at = items
        .iter()
        .position(|item| {
            let anchor = item.get(KEY_ANCHOR_SEQ).and_then(Value::as_i64);
            anchor
                .zip(summary_seq)
                .is_some_and(|(anchor, seq)| anchor > seq)
        })
        .unwrap_or(items.len());
    items.insert(at, entry);
    items
}

fn seg_type(segment: &Value) -> Option<&str> {
    segment.get("segType").and_then(Value::as_str)
}

fn seq_of(segment: &Value) -> Option<i64> {
    segment.get("seqNo").and_then(Value::as_i64)
}

fn text_of(segment: &Value) -> &str {
    segment
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn meta(segment: &Value) -> Option<&serde_json::Map<String, Value>> {
    segment.get("metadata").and_then(Value::as_object)
}

fn meta_str<'a>(segment: &'a Value, key: &str) -> &'a str {
    meta(segment)
        .and_then(|meta| meta.get(key))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// 后台换入的切点；只认整数（同图形版 `coversThroughSeqNoOf`）。
fn covers_through(summary: &Value) -> Option<i64> {
    meta(summary)?.get(META_COVERS_THROUGH_SEQ_NO)?.as_i64()
}

fn active_skills(summary: &Value) -> Vec<&str> {
    meta(summary)
        .and_then(|meta| meta.get(META_ACTIVE_SKILLS))
        .and_then(Value::as_array)
        .map(|skills| {
            skills
                .iter()
                .filter_map(Value::as_str)
                .filter(|name| !name.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "channel_history_tests.rs"]
mod tests;
