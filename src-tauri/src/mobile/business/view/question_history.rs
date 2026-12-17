//! 消息窗口里的提问历史（src/features/mobile-companion/bridgeQuestionHistory.ts）：每个提问段一条，
//! 带待回答 / 已回答 / 已失效三态；已回答摘要按宿主语言配标点，来源名取自提问卡的
//! `questionSource`（entities/chat/questionSource.ts）。

use serde_json::{Map, Value};

use super::budget::{clip_code_points, collapse_space, js_number_text, js_trim, str_of, truthy};
use super::messages::{Message, QuestionHistory, QuestionItem, QuestionMessage};
use super::phone_text::{clause_joiner, list_joiner, phone_text};
use super::types::{seg, MOBILE_HIDDEN_INPUT_KINDS, QUESTION_HISTORY_TEXT_LIMIT};
use super::{Segment, Texts, Thread};

const KIND_QUESTION: &str = "question";
const QUESTION_HISTORY_PREFIX: &str = "qh:";
const STATE_PENDING: &str = "pending";
const STATE_ANSWERED: &str = "answered";
const STATE_EXPIRED: &str = "expired";
/// 没有 `id` 的题按出现顺序编号（bridgeQuestionHistory.ts `specsOf`：`q${index + 1}`）。
const SPEC_ID_PREFIX: &str = "q";
/// 旧格式答案：单题选项以「, 」连接（`parseAnswers`）。
const LEGACY_ANSWER_SEPARATOR: &str = ", ";
const FREE_TEXT_NOTE_KEY: &str = "question.forwardMessage.note";
/// questionSource.ts L30 `QUESTION_SOURCE_META_KEY`。
const QUESTION_SOURCE_META_KEY: &str = "questionSource";
/// JS `String(object)` / `String(null)`。
const JS_OBJECT_TEXT: &str = "[object Object]";
const JS_NULL_TEXT: &str = "null";
const JS_ARRAY_JOINER: &str = ",";

/// bridgeQuestionHistory.ts L39 `Spec`。
struct Spec {
    id: String,
    question: String,
    options: Vec<String>,
    input_kind: String,
}

struct StoredAnswer {
    selected: Vec<String>,
    free_text: String,
}

/// bridgeQuestionHistory.ts L46 `labelsOf`：选项可以是 `{label}` 或字符串。
fn labels_of(raw: Option<&Value>) -> Vec<String> {
    let options = raw.and_then(Value::as_array).into_iter().flatten();
    options
        .map(|option| match option {
            Value::Object(item) => str_of(item.get("label")).to_owned(),
            Value::String(label) => label.clone(),
            _ => String::new(),
        })
        .filter(|label| !label.is_empty())
        .collect()
}

/// bridgeQuestionHistory.ts L54 `specsOf`：多题 `questions[]`（数组项也算对象，字段全空），
/// 旧格式只有 `question` + `options`。
fn specs_of(metadata: &Map<String, Value>) -> Vec<Spec> {
    let empty = Map::new();
    let raw = metadata.get("questions").and_then(Value::as_array);
    let records = raw.into_iter().flatten().filter_map(|spec| match spec {
        Value::Object(spec) => Some(spec),
        Value::Array(_) => Some(&empty),
        _ => None,
    });
    let specs: Vec<Spec> = records
        .enumerate()
        .map(|(index, spec)| {
            let id = str_of(spec.get("id"));
            Spec {
                id: if id.is_empty() {
                    format!("{SPEC_ID_PREFIX}{}", index + 1)
                } else {
                    id.to_owned()
                },
                question: str_of(spec.get("question")).to_owned(),
                options: labels_of(spec.get("options")),
                input_kind: str_of(spec.get("inputKind")).to_owned(),
            }
        })
        .collect();
    let legacy = str_of(metadata.get("question"));
    if !specs.is_empty() || legacy.is_empty() {
        return specs;
    }
    vec![Spec {
        id: format!("{SPEC_ID_PREFIX}1"),
        question: legacy.to_owned(),
        options: labels_of(metadata.get("options")),
        input_kind: String::new(),
    }]
}

/// JS `String(value)`（数组按元素 `String` 后以 `,` 连接，其中 null 为空串）。
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => JS_NULL_TEXT.to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => js_number_text(number.as_f64().unwrap_or(f64::NAN)),
        Value::String(text) => text.clone(),
        Value::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .map(|item| match item {
                    Value::Null => String::new(),
                    other => js_string(other),
                })
                .collect();
            parts.join(JS_ARRAY_JOINER)
        }
        Value::Object(_) => JS_OBJECT_TEXT.to_owned(),
    }
}

/// `String(value ?? "")`。
fn js_string_or_empty(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(other) => js_string(other),
    }
}

/// bridgeQuestionHistory.ts L77 `parseAnswers`：JSON `{answers: [{question_id, selected, free_text}]}`，
/// 同一题出现多次时后者覆盖（JS `Map` 保留首次的位置）；不是这种 JSON 时按旧格式归到第一题。
fn parse_answers(answer: &str, specs: &[Spec]) -> Vec<(String, StoredAnswer)> {
    let empty = Map::new();
    let parsed: Option<Value> = serde_json::from_str(answer).ok();
    let list = parsed.as_ref().and_then(|payload| match payload {
        Value::Object(record) => record.get("answers").and_then(Value::as_array),
        _ => None,
    });
    if let Some(list) = list {
        let mut out: Vec<(String, StoredAnswer)> = Vec::new();
        let records = list.iter().filter_map(|item| match item {
            Value::Object(item) => Some(item),
            Value::Array(_) => Some(&empty),
            _ => None,
        });
        for item in records {
            let id = js_string_or_empty(item.get("question_id"));
            let selected = item.get("selected").and_then(Value::as_array);
            let stored = StoredAnswer {
                selected: selected.into_iter().flatten().map(js_string).collect(),
                free_text: js_string_or_empty(item.get("free_text")),
            };
            match out.iter_mut().find(|(key, _)| *key == id) {
                Some(slot) => slot.1 = stored,
                None => out.push((id, stored)),
            }
        }
        return out;
    }
    let Some(first) = specs.first() else {
        return Vec::new();
    };
    let selected = answer
        .split(LEGACY_ANSWER_SEPARATOR)
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect();
    let stored = StoredAnswer {
        selected,
        free_text: String::new(),
    };
    vec![(first.id.clone(), stored)]
}

/// 任一题是手机上不展开的卡（bridgeQuestionHistory.ts L124）。
fn is_secret(specs: &[Spec]) -> bool {
    specs
        .iter()
        .any(|spec| MOBILE_HIDDEN_INPUT_KINDS.contains(&spec.input_kind.as_str()))
}

/// bridgeQuestionHistory.ts L128：已回答且不是手机上不展开的卡才有摘要；摘要为空也算没有。
fn answer_of(metadata: &Map<String, Value>, specs: &[Spec], texts: Texts) -> Option<String> {
    let answer = str_of(metadata.get("answer"));
    if answer.is_empty() || is_secret(specs) {
        return None;
    }
    Some(summary_text(answer, specs, texts)).filter(|summary| !summary.is_empty())
}

/// 提问段的已回答摘要（[`SegmentHints::answer_summary`](super::SegmentHints) 的现算值）。
pub fn answer_summary(metadata: &Map<String, Value>, texts: Texts) -> Option<String> {
    answer_of(metadata, &specs_of(metadata), texts)
}

/// bridgeQuestionHistory.ts L101 `answerSummary`：每题「选项、选项；补充：xxx」，多题用「；」连接。
fn summary_text(answer: &str, specs: &[Spec], texts: Texts) -> String {
    let answers = parse_answers(answer, specs);
    let ordered: Vec<&StoredAnswer> = if specs.is_empty() {
        answers.iter().map(|(_, stored)| stored).collect()
    } else {
        let found = |id: &str| answers.iter().find(|(key, _)| key == id);
        specs
            .iter()
            .filter_map(|spec| found(&spec.id).map(|(_, stored)| stored))
            .collect()
    };
    let clause = clause_joiner(texts);
    let parts: Vec<String> = ordered
        .into_iter()
        .filter_map(|item| {
            let chosen: Vec<&str> = item
                .selected
                .iter()
                .map(String::as_str)
                .filter(|label| !label.is_empty())
                .collect();
            let selected = chosen.join(list_joiner(texts));
            let free = js_trim(&collapse_space(&item.free_text)).to_owned();
            match (selected.is_empty(), free.is_empty()) {
                (true, true) => None,
                (false, true) => Some(selected),
                (true, false) => Some(free),
                (false, false) => {
                    let note = phone_text(texts, FREE_TEXT_NOTE_KEY, &[("text", &free)]);
                    Some(format!("{selected}{clause}{note}"))
                }
            }
        })
        .collect();
    clip_code_points(&parts.join(clause), QUESTION_HISTORY_TEXT_LIMIT)
}

/// questionSource.ts L52 `readQuestionSource` + bridgeQuestionHistory.ts L130：来源名，
/// 没给名字时退回 workerId；没有来源（或 workerId 为空）为空串。
pub fn question_source_name(metadata: &Map<String, Value>) -> String {
    let Some(Value::Object(source)) = metadata.get(QUESTION_SOURCE_META_KEY) else {
        return String::new();
    };
    let worker_id = js_trim(str_of(source.get("workerId")));
    let name = js_trim(str_of(source.get("name")));
    let shown = if name.is_empty() { worker_id } else { name };
    if worker_id.is_empty() {
        String::new()
    } else {
        shown.to_owned()
    }
}

/// bridgeQuestionHistory.ts L118 `questionHistoryOf`。已回答摘要与来源名：有呈现提示用提示，
/// 没有就按上面两个函数现算（手机上不展开的卡不发摘要）。
pub fn question_history_of(thread: &Thread<'_>, segment: &Segment) -> Option<Message> {
    if segment.seg_type != seg::ASK_QUESTION {
        return None;
    }
    let metadata = &segment.metadata;
    let question_id = str_of(metadata.get("questionId"));
    if question_id.is_empty() {
        return None;
    }
    let specs = specs_of(metadata);
    let secret = is_secret(&specs);
    let answer = str_of(metadata.get("answer"));
    let state = if !answer.is_empty() {
        STATE_ANSWERED
    } else if truthy(metadata.get("answerExpired")) {
        STATE_EXPIRED
    } else {
        STATE_PENDING
    };
    let hint = thread.hint(&segment.id);
    let summary = match hint.and_then(|hint| hint.answer_summary.clone()) {
        Some(summary) => Some(summary).filter(|_| !answer.is_empty() && !secret),
        None => answer_of(metadata, &specs, thread.texts),
    };
    let source = hint
        .and_then(|hint| hint.question_source.clone())
        .unwrap_or_else(|| question_source_name(metadata));
    let items = specs
        .iter()
        .map(|spec| QuestionItem {
            question: clip_code_points(&spec.question, QUESTION_HISTORY_TEXT_LIMIT),
            options: spec.options.clone(),
        })
        .collect();
    let question = QuestionHistory {
        state,
        items,
        answer: summary.filter(|summary| !summary.is_empty()),
        source: Some(source).filter(|name| !name.is_empty()),
        secret,
    };
    Some(Message::Question(QuestionMessage {
        id: format!("{QUESTION_HISTORY_PREFIX}{question_id}"),
        is_user: false,
        kind: KIND_QUESTION,
        text: String::new(),
        question,
    }))
}
