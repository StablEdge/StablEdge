//! 在跑这一轮里的审批卡 / 提问卡。终端落库不收这两种帧（`consume_event` 不认），图形版是前端
//! 落成 `tool_permission` / `ask_question` 段（`streamHandlers/toolSegmentMetadata.ts`
//! `permissionMetadata`、`streamMisc.ts` `handleAskUserQuestion`），这里按同一形状合成，叠在
//! 这一轮里，投影据此出 `a:` / `q:` 待处理项。
//!
//! 谁处理了卡（手机经 `host_api`、终端里的人经 `turn.approve` / `turn.answer`）都走
//! `tui_bridge::turn_hitl`，那里成功后调 [`settled`] 改卡片状态；一轮结束时还在等的卡丢掉。
use serde_json::{json, Map, Value};

use super::live::{self, Turn};

const KIND_PERMISSION: &str = "tool_permission_request";
const KIND_QUESTION: &str = "ask_user_question";
const SEG_PERMISSION: &str = "tool_permission";
const SEG_QUESTION: &str = "ask_question";
const ROLE_ASSISTANT: &str = "assistant";
const STATUS_PENDING: &str = "pending";
const LIVE_ID_PREFIX: &str = "live-";

/// 一张合成卡：`after` 是它出现时这一轮已有的段数，插在那之后。
#[derive(Debug, Clone)]
pub(super) struct Card {
    pub(super) raw_id: String,
    seg_type: &'static str,
    after: usize,
    created_at: i64,
    pub(super) metadata: Map<String, Value>,
}

impl Card {
    pub(super) fn is_question(&self) -> bool {
        self.seg_type == SEG_QUESTION
    }

    pub(super) fn pending(&self) -> bool {
        if self.is_question() {
            return !truthy(self.metadata.get("answer"))
                && !truthy(self.metadata.get("answerExpired"));
        }
        self.metadata.get("status").and_then(Value::as_str) == Some(STATUS_PENDING)
    }
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0),
        Some(_) => true,
    }
}

fn text<'a>(frame: &'a Value, key: &str) -> Option<&'a str> {
    frame
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
}

fn put(map: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(value) = value.filter(|value| !value.is_null()) {
        map.insert(key.to_owned(), value);
    }
}

/// toolSegmentMetadata.ts `permissionMetadata`（`undefined` 的键不写）。
fn permission_metadata(frame: &Value, approval_id: &str) -> Map<String, Value> {
    let mut map = Map::new();
    map.insert("approvalId".into(), Value::from(approval_id));
    map.insert(
        "toolName".into(),
        Value::from(text(frame, "tool_name").unwrap_or("")),
    );
    let input = frame.get("tool_input").filter(|v| v.is_object());
    map.insert(
        "toolInput".into(),
        input.cloned().unwrap_or_else(|| json!({})),
    );
    map.insert("status".into(), Value::from(STATUS_PENDING));
    let string = |key: &str| text(frame, key).map(Value::from);
    put(&mut map, "kind", string("kind"));
    let seconds = frame.get("timeout_seconds").filter(|v| v.is_number());
    put(&mut map, "timeoutSeconds", seconds.cloned());
    put(&mut map, "timeoutCategory", string("timeout_category"));
    put(&mut map, "sessionKey", string("session_key"));
    let label = ["subagent_label", "subagent_instance_id", "subagent_name"]
        .iter()
        .find_map(|key| text(frame, key));
    put(&mut map, "subagentLabel", label.map(Value::from));
    let turn_wide = frame.get("turn_wide_allowed") == Some(&Value::Bool(true));
    map.insert("turnWideAllowed".into(), Value::Bool(turn_wide));
    let single = text(frame, "approval_scope") == Some("single_call");
    put(
        &mut map,
        "approvalScope",
        single.then_some(Value::from("single_call")),
    );
    put(&mut map, "mcp", frame.get("mcp").cloned());
    put(&mut map, "riskLevel", string("risk_level"));
    put(&mut map, "riskReason", string("risk_reason"));
    put(&mut map, "approvalMode", string("approval_mode"));
    map
}

/// streamMisc.ts `handleAskUserQuestion` + questionSpecKinds.ts（只取投影要的 `inputKind`）。
fn question_metadata(frame: &Value, question_id: &str) -> Map<String, Value> {
    let options_of = |raw: Option<&Value>| -> Value {
        let items = raw.and_then(Value::as_array).into_iter().flatten();
        let labelled = items.filter(|option| text(option, "label").is_some());
        Value::Array(labelled.cloned().collect())
    };
    let specs = frame.get("questions").and_then(Value::as_array);
    let mut questions: Vec<Value> = specs
        .into_iter()
        .flatten()
        .filter(|item| item.is_object())
        .enumerate()
        .filter_map(|(index, item)| {
            let question = text(item, "question")?;
            let id = text(item, "id")
                .or_else(|| text(item, "question_id"))
                .map_or_else(|| format!("q{}", index + 1), str::to_owned);
            let mut spec = json!({
                "id": id,
                "question": question,
                "options": options_of(item.get("options")),
                "allowMultiple": truthy(item.get("allow_multiple")),
            });
            if let Some(kind) = text(item, "input_kind") {
                spec["inputKind"] = Value::from(kind);
            }
            Some(spec)
        })
        .collect();
    if questions.is_empty() {
        questions.push(json!({
            "id": "q1",
            "question": text(frame, "question").unwrap_or(""),
            "options": options_of(frame.get("options")),
            "allowMultiple": truthy(frame.get("allow_multiple")),
        }));
    }
    let first = questions[0].clone();
    let mut map = Map::new();
    map.insert("questionId".into(), Value::from(question_id));
    map.insert("question".into(), first["question"].clone());
    map.insert("options".into(), first["options"].clone());
    map.insert("allowMultiple".into(), first["allowMultiple"].clone());
    map.insert("questions".into(), Value::Array(questions));
    let seconds = frame.get("timeout_seconds").filter(|v| v.is_number());
    put(&mut map, "timeoutSeconds", seconds.cloned());
    put(
        &mut map,
        "timeoutCategory",
        text(frame, "timeout_category").map(Value::from),
    );
    map
}

/// 这一帧是审批 / 提问就合成一张卡。
pub(super) fn card_of(kind: &str, frame: &Value, after: usize) -> Option<Card> {
    let (raw_id, seg_type, metadata) = match kind {
        KIND_PERMISSION => {
            let id = text(frame, "approval_id")?;
            (id, SEG_PERMISSION, permission_metadata(frame, id))
        }
        KIND_QUESTION => {
            let id = text(frame, "question_id")?;
            (id, SEG_QUESTION, question_metadata(frame, id))
        }
        _ => return None,
    };
    Some(Card {
        raw_id: raw_id.to_owned(),
        seg_type,
        after,
        created_at: chrono::Utc::now().timestamp_millis(),
        metadata,
    })
}

/// 一轮结束：还在等的卡作废（sidecar 那边也不再等）。
pub(super) fn drop_pending(cards: &mut Vec<Card>) {
    cards.retain(|card| !card.pending());
}

/// 把这一轮的卡插进段表：`base` 是这一轮第一段的位置。
pub(super) fn insert_cards(segments: &mut Vec<Value>, base: usize, turn: &Turn, thread_id: &str) {
    let mut cards: Vec<&Card> = turn.cards.iter().collect();
    cards.sort_by_key(|card| card.after);
    for (inserted, card) in cards.into_iter().enumerate() {
        let at = (base + card.after + inserted).min(segments.len());
        let before = at.checked_sub(1).and_then(|index| segments.get(index));
        let seq_no = before
            .and_then(|segment| segment.get("seqNo"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let turn_id = turn.card_turn_id().map(str::to_owned).or_else(|| {
            before
                .and_then(|segment| segment.get("turnId"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
        let segment = json!({
            "id": format!("{LIVE_ID_PREFIX}{}", card.raw_id),
            "threadId": thread_id,
            "turnId": turn_id.unwrap_or_else(|| format!("{LIVE_ID_PREFIX}{}", card.raw_id)),
            "seqNo": seq_no,
            "createdAt": card.created_at,
            "role": ROLE_ASSISTANT,
            "segType": card.seg_type,
            "content": "",
            "metadata": Value::Object(card.metadata.clone()),
        });
        segments.insert(at, segment);
    }
}

/// 审批 / 回答已经交给 sidecar（`tui_bridge::turn_hitl` 成功后调）。`accepted` 为假表示 sidecar
/// 那边已经不等这张卡了（超时 / 这一轮已结束）。
pub(crate) enum HitlSettled<'a> {
    Approval {
        approval_id: &'a str,
        approved: bool,
        accepted: bool,
    },
    Answer {
        question_id: &'a str,
        /// 交给 sidecar 的 `{answers}` JSON 串（同图形版写进 `metadata.answer` 的值）。
        answer: &'a str,
        accepted: bool,
    },
}

/// 改合成卡的状态（同图形版 `submitToolApproval` / `submitQuestionAnswer` 改段 metadata）。
/// 业务层没在跑时什么也不做。
pub(crate) fn settled(event: HitlSettled<'_>) {
    let mut live = live::lock();
    match event {
        HitlSettled::Approval {
            approval_id,
            approved,
            accepted,
        } => {
            let Some(card) = live.card_mut(approval_id) else {
                return;
            };
            let status = match (accepted, approved) {
                (false, _) => "expired",
                (true, true) => "approved",
                (true, false) => "denied",
            };
            card.metadata.insert("status".into(), Value::from(status));
        }
        HitlSettled::Answer {
            question_id,
            answer,
            accepted,
        } => {
            let Some(card) = live.card_mut(question_id) else {
                return;
            };
            if accepted {
                card.metadata.insert("answer".into(), Value::from(answer));
            } else {
                card.metadata
                    .insert("answerExpired".into(), Value::Bool(true));
            }
        }
    }
    drop(live);
    super::kick();
}

#[cfg(test)]
#[path = "live_hitl_tests.rs"]
mod tests;
