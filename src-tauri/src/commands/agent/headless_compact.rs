//! 压缩帧落成摘要段，口径照图形版 `streamHandlers/streamCompact.ts`（同步压缩 `compact`）与
//! `streamBackgroundCompact.ts`（后台换入 `compact_applied`）：
//! - 摘要正文为空、或缺权威 `cache_epoch`（< 1）不落；
//! - 后台换入缺 `compaction_id`、或切点定位不了不落，落了就带 `coversThroughSeqNo`（落库时由
//!   [`SummaryCut`] 算出）与 `background: true`；
//! - 同一轮里已有正文相同的摘要段就不再落。
//!
//! 落下的段下一轮由 `channel_history` 从它切起重建 history；缓存阶段随整轮落库推上去
//! （`channel_threads::replace_turn`）。`compact_started` / `compact_failed` 的过程卡片不落：
//! 纯终端没人看进行中状态，失败也不改变上下文。

use serde_json::{json, Map, Value};

use super::headless_transcript::TurnTranscript;
use crate::commands::storage::channel_threads::{SummaryCut, TurnSegment, SEG_SUMMARY};
use crate::ipc::constants::agent_sse_events::COMPACT_APPLIED;

/// 同步压缩成功帧（前端 `SSE_EVENT.COMPACT`）。
const COMPACT: &str = "compact";
const ROLE_ASSISTANT: &str = "assistant";
/// `cut_anchor` 的两种形态（`background_compact_constants.py`）。
const CUT_ANCHOR_SEQ: &str = "seq";
const CUT_ANCHOR_MODEL_ITERATION: &str = "model_iteration_id";
const MESSAGES_RETAINED: &str = "messages_retained";

/// 是压缩结果帧就吸收并返回 `true`（不论落没落段），其余帧原样交还。
pub(super) fn absorb(transcript: &mut TurnTranscript, event: &Value) -> bool {
    let background = match event.get("type").and_then(Value::as_str) {
        Some(COMPACT) => false,
        Some(COMPACT_APPLIED) => true,
        _ => return false,
    };
    let Some(segment) = summary_segment(event, background) else {
        return true;
    };
    let duplicate = transcript
        .segments()
        .iter()
        .any(|existing| existing.seg_type == SEG_SUMMARY && existing.content == segment.content);
    if !duplicate {
        transcript.push_segment(segment);
    }
    true
}

fn summary_segment(event: &Value, background: bool) -> Option<TurnSegment> {
    let summary = str_of(event, "summary_text");
    let epoch = number_of(event, "cache_epoch") as u64;
    if summary.is_empty() || epoch < 1 {
        return None;
    }
    let cut = if background {
        if str_of(event, "compaction_id").is_empty() {
            return None;
        }
        Some(cut_of(event.get("cut_anchor"))?)
    } else {
        None
    };
    let mut metadata = json!({
        "tokensBefore": number_of(event, "tokens_before"),
        "tokensAfter": number_of(event, "tokens_after"),
        "messagesCompacted": number_of(event, "messages_compacted"),
        // 前端取自进行中卡片；纯终端不落那张卡片。
        "messagesBefore": 0,
        "attachmentsText": str_of(event, "attachments_text"),
        "skillRuntimeState": skill_runtime_state(event.get("skill_runtime_state")),
        "cacheEpoch": epoch,
    });
    let fields = metadata.as_object_mut().expect("json! 构造的是 object");
    persistence_fields(event, fields);
    if background {
        fields.insert("background".to_owned(), true.into());
        let retained = number_of(event, MESSAGES_RETAINED);
        if retained > 0 {
            fields.insert("messagesRetained".to_owned(), retained.into());
        }
    }
    // `created_at` 私有、只由构造函数定，所以先构造再补字段，不用结构体更新语法。
    let mut segment = TurnSegment::text(SEG_SUMMARY, summary.to_owned());
    segment.role = ROLE_ASSISTANT;
    segment.metadata = Some(metadata);
    segment.summary_cut = cut;
    Some(segment)
}

/// 切点指向原样保留的第一条消息：`{seq}` 是历史项首段的序号，盖到它之前；`{model_iteration_id}`
/// 是本轮某次迭代，序号要等落库编号时才知道。
fn cut_of(anchor: Option<&Value>) -> Option<SummaryCut> {
    let anchor = anchor?.as_object()?;
    if let Some(seq) = anchor.get(CUT_ANCHOR_SEQ).and_then(Value::as_i64) {
        return Some(SummaryCut::Through(seq - 1));
    }
    anchor
        .get(CUT_ANCHOR_MODEL_ITERATION)
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(|id| SummaryCut::BeforeIteration(id.to_owned()))
}

/// 前端 `compactPersistenceFields`：补发的 head（带它的 definitionState）、压缩时已激活的技能。
fn persistence_fields(event: &Value, fields: &mut Map<String, Value>) {
    let head = str_of(event, "reissue_head");
    if !head.is_empty() {
        fields.insert("reissueHead".to_owned(), head.into());
        if let Some(state) = event
            .get("reissue_definition_state")
            .filter(|state| state.is_object())
        {
            fields.insert("reissueDefinitionState".to_owned(), state.clone());
        }
    }
    let skills: Vec<&str> = event
        .get("active_skills")
        .and_then(Value::as_array)
        .map(|skills| {
            skills
                .iter()
                .filter_map(Value::as_str)
                .filter(|name| !name.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if !skills.is_empty() {
        fields.insert("activeSkills".to_owned(), json!(skills));
    }
}

/// 前端 `parseSkillRuntimeState`：只留四个字段都合法的项。
fn skill_runtime_state(value: Option<&Value>) -> Vec<Value> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let name = item
                .get("skill_name")?
                .as_str()
                .filter(|name| !name.is_empty())?;
            let fingerprint = item.get("fingerprint")?.as_str()?;
            let sections = item.get("loaded_section_ids")?.as_array()?;
            if !sections.iter().all(Value::is_string) {
                return None;
            }
            // 原值照拷：转成 f64 再写回会把毫秒时间戳序列化成 `1.7e12` 这种形状。
            let last_used_at = item.get("last_used_at").filter(|at| at.is_number())?;
            Some(json!({
                "skill_name": name,
                "fingerprint": fingerprint,
                "loaded_section_ids": sections,
                "last_used_at": last_used_at,
            }))
        })
        .collect()
}

fn str_of<'a>(event: &'a Value, key: &str) -> &'a str {
    event.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 前端 `Number(x) || 0` 的整数版：缺失、非数、负数都按 0。
fn number_of(event: &Value, key: &str) -> i64 {
    event
        .get(key)
        .and_then(|value| value.as_i64().or_else(|| value.as_f64().map(|n| n as i64)))
        .unwrap_or(0)
        .max(0)
}

#[cfg(test)]
#[path = "headless_compact_tests.rs"]
mod tests;
