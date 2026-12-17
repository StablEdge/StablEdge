//! 待处理项（审批 / 提问 / 待确定）：snapshot.ts `needOf`、bridgeTimeout.ts `timedNeedsOf`、
//! bridgeNeeds.ts `needFrames` / `closedResolution`。限时与判过期在 phase.rs。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::approval::approval_detail;
use super::budget::{clip, js_number, one_line, str_of, truthy};
use super::phase::{category_of, deadline_of, has, is_category, is_past_deadline, STATUS_PENDING};
use super::types::{
    frame, seg, CardTimeouts, COMMAND_PREVIEW_CHARS, MOBILE_HIDDEN_INPUT_KINDS, QUESTION_TEXT_LIMIT,
};
use super::{Segment, Thread};

pub const NEED_APPROVAL: &str = "a:";
pub const NEED_QUESTION: &str = "q:";
pub const NEED_DECISION: &str = "d:";
const KIND_APPROVAL: &str = "approval";
const KIND_QUESTION: &str = "question";
const STATUS_APPROVED: &str = "approved";
const STATUS_DENIED: &str = "denied";
const STATUS_EXPIRED: &str = "expired";
/// 审批命令预览依次取的参数键（snapshot.ts `commandPreview`）。
const COMMAND_KEYS: &[&str] = &["command", "input", "path", "url"];

/// `need.closed` 的 resolution / by。
pub type Resolution = (&'static str, &'static str);

#[derive(Debug, Clone, Serialize)]
pub struct Question {
    pub id: String,
    pub question: String,
    pub options: Vec<String>,
    pub allow_multiple: bool,
}

/// snapshot.ts `MobileNeed` + bridgeTimeout.ts `TimedNeed`；字段顺序与 TS 展开顺序一致。
#[derive(Debug, Clone, Default, Serialize)]
pub struct Need {
    pub conversation_id: String,
    pub conversation_title: String,
    pub created_at: i64,
    pub id: String,
    pub kind: &'static str,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub questions: Option<Vec<Question>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
    pub answerable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<Value>,
    pub timeout_category: String,
    pub expires_at: Value,
    pub untimed: bool,
}

/// 推过 / 要推的一项：帧里发 `json`，其余字段供增量与关闭判定用。
#[derive(Debug, Clone, PartialEq)]
pub struct NeedRecord {
    pub id: String,
    pub conversation_id: String,
    pub expires_at: Option<f64>,
    pub untimed: bool,
    pub json: Value,
}

impl NeedRecord {
    /// 待确定项：原样透传，不限时（bridgeTimeout.ts `nextDeadline` 按不限时跳过）。
    pub fn from_decision(need: &Value) -> Option<Self> {
        let id = str_of(need.get("id"));
        if !id.starts_with(NEED_DECISION) {
            return None;
        }
        Some(Self {
            id: id.to_owned(),
            conversation_id: str_of(need.get("conversation_id")).to_owned(),
            expires_at: None,
            untimed: false,
            json: need.clone(),
        })
    }
}

/// snapshot.ts `commandPreview`。
fn command_preview(input: Option<&Value>) -> String {
    let Some(input) = input.filter(|value| value.is_object() || value.is_array()) else {
        return String::new();
    };
    let text = COMMAND_KEYS
        .iter()
        .map(|key| str_of(input.get(*key)))
        .find(|text| !text.is_empty())
        .unwrap_or("");
    one_line(text, COMMAND_PREVIEW_CHARS)
}

/// snapshot.ts `questionsOf`：题号按原数组下标；选项原文不裁；任一题是密钥类则不能在手机上答。
fn questions_of(metadata: &Map<String, Value>) -> (Vec<Question>, bool) {
    let empty = Map::new();
    let mut secret = false;
    let mut questions = Vec::new();
    let raw = metadata.get("questions").and_then(Value::as_array);
    for (index, item) in raw.into_iter().flatten().enumerate() {
        let spec = match item {
            Value::Object(spec) => spec,
            Value::Array(_) => &empty,
            _ => continue,
        };
        if MOBILE_HIDDEN_INPUT_KINDS.contains(&str_of(spec.get("inputKind"))) {
            secret = true;
        }
        let id = str_of(spec.get("id"));
        let options = spec.get("options").and_then(Value::as_array);
        questions.push(Question {
            id: if id.is_empty() {
                format!("q{}", index + 1)
            } else {
                id.to_owned()
            },
            question: clip(str_of(spec.get("question")), QUESTION_TEXT_LIMIT),
            options: options
                .into_iter()
                .flatten()
                .map(|option| str_of(option.get("label")).to_owned())
                .filter(|label| !label.is_empty())
                .collect(),
            allow_multiple: spec.get("allowMultiple") == Some(&Value::Bool(true)),
        });
    }
    let legacy = str_of(metadata.get("question"));
    if questions.is_empty() && !legacy.is_empty() {
        questions.push(Question {
            id: "q1".to_owned(),
            question: clip(legacy, QUESTION_TEXT_LIMIT),
            options: Vec::new(),
            allow_multiple: false,
        });
    }
    (questions, secret)
}

/// snapshot.ts `needOf`：仍在等待的审批 / 提问；限时字段由 [`timed_needs_of`] 补。
pub fn need_of(segment: &Segment, thread: &Thread<'_>) -> Option<Need> {
    let metadata = &segment.metadata;
    let mut need = Need {
        conversation_id: thread.id().to_owned(),
        conversation_title: thread.input.meta.title.clone(),
        created_at: segment.created_at,
        kind: KIND_APPROVAL,
        answerable: true,
        ..Need::default()
    };
    if segment.seg_type == seg::TOOL_PERMISSION {
        let approval_id = str_of(metadata.get("approvalId"));
        let status = str_of(metadata.get("status"));
        if approval_id.is_empty() || !(status.is_empty() || status == STATUS_PENDING) {
            return None;
        }
        let tool = str_of(metadata.get("toolName")).to_owned();
        let command = command_preview(metadata.get("toolInput"));
        let subagent = str_of(metadata.get("subagentLabel"));
        need.id = format!("{NEED_APPROVAL}{approval_id}");
        need.title = if command.is_empty() {
            tool.clone()
        } else {
            command.clone()
        };
        let reason = if subagent.is_empty() {
            tool.clone()
        } else {
            format!("{subagent} · {tool}")
        };
        need.reason = Some(reason);
        need.command = Some(command);
        need.tool_name = Some(tool);
        need.approval = thread
            .hint(&segment.id)
            .and_then(|hint| hint.approval.clone())
            .or_else(|| Some(approval_detail(metadata, thread.texts)));
        return Some(need);
    }
    if segment.seg_type != seg::ASK_QUESTION {
        return None;
    }
    let question_id = str_of(metadata.get("questionId"));
    if question_id.is_empty()
        || truthy(metadata.get("answer"))
        || truthy(metadata.get("answerExpired"))
    {
        return None;
    }
    let (questions, secret) = questions_of(metadata);
    need.id = format!("{NEED_QUESTION}{question_id}");
    need.kind = KIND_QUESTION;
    need.title = questions
        .first()
        .map(|q| q.question.clone())
        .unwrap_or_default();
    need.options = Some(
        questions
            .first()
            .map(|q| q.options.clone())
            .unwrap_or_default(),
    );
    need.questions = Some(questions);
    need.answerable = !secret;
    Some(need)
}

/// bridgeTimeout.ts `timedNeedsOf`：一条对话里待处理的审批 / 提问，带限时字段，过期的不要。
/// 见过不限时的卡记进 `released`，之后一直给 `expires_at: null`。
pub fn timed_needs_of(
    thread: &Thread<'_>,
    settings: &CardTimeouts,
    released: &mut HashSet<String>,
    now: i64,
) -> Vec<NeedRecord> {
    let mut out = Vec::new();
    for segment in &thread.segments {
        let Some(mut need) = need_of(segment, thread) else {
            continue;
        };
        let category = category_of(segment);
        let untimed = is_category(&category) && has(&settings.untimed, &category);
        if untimed {
            released.insert(need.id.clone());
        }
        let expires = deadline_of(segment).filter(|_| !untimed && !released.contains(&need.id));
        need.timeout_category = category;
        need.expires_at = js_number(expires);
        need.untimed = untimed;
        if is_past_deadline(expires, untimed, now) {
            continue;
        }
        out.push(NeedRecord {
            id: need.id.clone(),
            conversation_id: need.conversation_id.clone(),
            expires_at: expires,
            untimed,
            json: serde_json::to_value(&need).unwrap_or(Value::Null),
        });
    }
    out
}

/// bridgeNeeds.ts `needFrames`：新出现的 opened、内容变了的 updated（按新顺序），消失的 closed（按旧顺序）。
pub fn need_frames(
    previous: &[NeedRecord],
    next: &[NeedRecord],
    mut closed: impl FnMut(&NeedRecord) -> Resolution,
) -> Vec<(&'static str, Map<String, Value>)> {
    let mut frames = Vec::new();
    let one = |key: &str, value: Value| Map::from_iter([(key.to_owned(), value)]);
    for need in next {
        match previous.iter().find(|before| before.id == need.id) {
            None => frames.push((frame::NEED_OPENED, one("need", need.json.clone()))),
            Some(before) if before.json != need.json => {
                frames.push((frame::NEED_UPDATED, one("need", need.json.clone())));
            }
            Some(_) => {}
        }
    }
    for need in previous {
        if next.iter().any(|item| item.id == need.id) {
            continue;
        }
        let (resolution, by) = closed(need);
        let body = json!({ "need_id": need.id, "resolution": resolution, "by": by });
        frames.push((
            frame::NEED_CLOSED,
            body.as_object().cloned().unwrap_or_default(),
        ));
    }
    frames
}

/// bridgeNeeds.ts `closedResolution`（含 `decisionResolution`）。`declined` 用掉即删（TS `declinedByPhone`）。
pub fn closed_resolution(
    need: &NeedRecord,
    by_phone: bool,
    threads: &[Thread<'_>],
    declined: &mut HashSet<String>,
    answered_decisions: &[String],
    now: i64,
) -> Resolution {
    let by = if by_phone { "phone" } else { "desktop" };
    if need.id.len() > NEED_DECISION.len() && need.id.starts_with(NEED_DECISION) {
        if by_phone || has(answered_decisions, &need.id) {
            return ("answered", by);
        }
        return ("closed", by);
    }
    let approval = need
        .id
        .strip_prefix(NEED_APPROVAL)
        .filter(|raw| !raw.is_empty());
    let question = need
        .id
        .strip_prefix(NEED_QUESTION)
        .filter(|raw| !raw.is_empty());
    let segment = threads
        .iter()
        .find(|thread| thread.id() == need.conversation_id)
        .and_then(|thread| {
            thread.segments.iter().find(|segment| match approval {
                Some(raw) => {
                    segment.seg_type == seg::TOOL_PERMISSION
                        && segment.meta("approvalId").and_then(Value::as_str) == Some(raw)
                }
                None => {
                    segment.seg_type == seg::ASK_QUESTION
                        && segment.meta("questionId").and_then(Value::as_str) == question
                }
            })
        });
    let empty = Map::new();
    let metadata = segment.map_or(&empty, |segment| &segment.metadata);
    let status = metadata.get("status").and_then(Value::as_str);
    let pending = if approval.is_some() {
        status.unwrap_or(STATUS_PENDING) == STATUS_PENDING
    } else {
        !truthy(metadata.get("answer"))
    };
    if status == Some(STATUS_EXPIRED)
        || truthy(metadata.get("answerExpired"))
        || (segment.is_some() && pending && is_past_deadline(need.expires_at, need.untimed, now))
    {
        return ("expired", "timeout");
    }
    if declined.remove(&need.id) {
        return ("declined", "phone");
    }
    let resolution = match status {
        Some(STATUS_APPROVED) => "allowed",
        Some(STATUS_DENIED) => "rejected",
        _ if truthy(metadata.get("answer")) => "answered",
        _ => "closed",
    };
    (resolution, by)
}
