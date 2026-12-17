//! 导出条目 → Markdown 块（前端 `renderBlocks.ts`）：用户（含附件、系统轮）、助手回合（回复、方案、
//! 问答、子代理、工具）、压缩标记。只读段的 `content` 与白名单里的展示用 metadata。

use serde_json::Value;

use super::collect::{AssistantItem, ExportItem, Seg};
use super::constants::{keys, SECRET_INPUT_KINDS, WAKE_MARKERS};
use super::safe::{
    escape_inline, format_attachment, js_trim, replace_file_markers, safe_markdown_body,
    strip_definition_blocks,
};
use super::tool::{render_tool_block, render_tool_permission};
use super::Translate;
use crate::commands::storage::plan_segments;

const IMAGE_ATTACHMENTS_META_KEY: &str = "imageAttachments";
const LEGACY_IMAGE_ATTACHMENTS_META_KEY: &str = "image_attachments";
const LIST_SEPARATOR: &str = ", ";
const ANSWER_SEPARATOR: &str = "; ";
/// JS 模板串里 `undefined` 的写法（子代理状态缺失时原样照搬）。
const JS_UNDEFINED: &str = "undefined";

/// JS `String(value)` 的近似：字符串原样，其余按 JSON 写法。
fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// JS 真值判断。
fn js_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn str_field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn image_attachments(segment: &Seg) -> &[Value] {
    segment
        .meta(IMAGE_ATTACHMENTS_META_KEY)
        .or_else(|| segment.meta(LEGACY_IMAGE_ATTACHMENTS_META_KEY))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// 前端 `segmentHasAttachments`：两种键名任一是非空数组。
fn has_attachments(segment: &Seg) -> bool {
    [
        IMAGE_ATTACHMENTS_META_KEY,
        LEGACY_IMAGE_ATTACHMENTS_META_KEY,
    ]
    .into_iter()
    .any(|key| {
        segment
            .meta(key)
            .and_then(Value::as_array)
            .is_some_and(|list| !list.is_empty())
    })
}

/// 前端 `midRoundDeliveryOf`：`midRoundDelivery` 是对象且 `delivery_id` 是非空字符串。
fn is_mid_round(segment: &Seg) -> bool {
    segment
        .meta("midRoundDelivery")
        .and_then(Value::as_object)
        .and_then(|marker| marker.get("delivery_id"))
        .and_then(Value::as_str)
        .is_some_and(|id| !id.is_empty())
}

/// 前端 `isSystemTurn`：带来源、正文以后台送达标记开头，或既没正文也没附件。
fn is_system_turn(raw: &str, segment: &Seg) -> bool {
    let has_origin = segment
        .meta("systemOrigin")
        .and_then(Value::as_str)
        .is_some_and(|origin| !origin.is_empty());
    if has_origin || WAKE_MARKERS.iter().any(|marker| raw.starts_with(marker)) {
        return true;
    }
    js_trim(raw).is_empty() && !has_attachments(segment)
}

pub(super) fn render_user(segment: &Seg, t: Translate<'_>) -> String {
    let raw = strip_definition_blocks(&segment.content);
    if is_system_turn(&raw, segment) {
        if js_trim(&raw).is_empty() {
            return String::new();
        }
        let quoted = safe_markdown_body(js_trim(&raw))
            .split('\n')
            .map(|line| {
                if line.is_empty() {
                    ">".to_owned()
                } else {
                    format!("> {line}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
        // 轮中送达与界面提示条一致：标出它是在本轮还没结束时送达的。
        let heading = if is_mid_round(segment) {
            keys::SYSTEM_MID_ROUND
        } else {
            keys::SYSTEM
        };
        return format!("### {}\n\n{quoted}", t(heading, &[]));
    }
    let text = replace_file_markers(&raw);
    let body = js_trim(&text);
    let mut lines = vec![format!("### {}", t(keys::USER, &[])), String::new()];
    if !body.is_empty() {
        lines.push(safe_markdown_body(body));
    }
    let images: Vec<String> = image_attachments(segment)
        .iter()
        .map(|img| format_attachment(str_field(img, "name"), str_field(img, "path")))
        .collect();
    if !images.is_empty() {
        if !body.is_empty() {
            lines.push(String::new());
        }
        let files = images.join(LIST_SEPARATOR);
        lines.push(t(keys::ATTACHMENTS, &[("files", &files)]));
    }
    lines.join("\n")
}

/// `metadata.answer` 是 `{"answers":[…]}` 的 JSON 串；解析不了为 `None`。
fn parse_answers(answer: Option<&Value>) -> Option<Vec<Value>> {
    let raw = answer?.as_str().filter(|raw| !raw.is_empty())?;
    let parsed: Value = serde_json::from_str(raw).ok()?;
    parsed.get("answers")?.as_array().cloned()
}

fn is_secret_question(spec: &Value) -> bool {
    let kind = str_field(spec, "inputKind");
    SECRET_INPUT_KINDS.contains(&kind)
}

fn answer_text(spec: &Value, item: Option<&Value>, t: Translate<'_>) -> String {
    if is_secret_question(spec) {
        return t(keys::ANSWER_SECRET, &[]);
    }
    let Some(item) = item else {
        return t(keys::ANSWER_NONE, &[]);
    };
    let mut parts: Vec<String> = item
        .get("selected")
        .and_then(Value::as_array)
        .map(|selected| selected.iter().map(js_string).collect())
        .unwrap_or_default();
    parts.push(js_trim(str_field(item, "free_text")).to_owned());
    let parts: Vec<String> = parts
        .iter()
        .filter(|part| !part.is_empty())
        .map(|part| escape_inline(part))
        .collect();
    if parts.is_empty() {
        t(keys::ANSWER_NONE, &[])
    } else {
        parts.join(ANSWER_SEPARATOR)
    }
}

pub(super) fn render_ask_question(segment: &Seg, t: Translate<'_>) -> String {
    let questions: Vec<Value> = match segment.meta("questions").and_then(Value::as_array) {
        Some(list) => list.clone(),
        None => {
            let question = segment.meta("question").map(js_string).unwrap_or_default();
            vec![serde_json::json!({ "id": "q1", "question": question, "options": [] })]
        }
    };
    let answers = parse_answers(segment.meta("answer"));
    let expired = segment.meta("answerExpired").is_some_and(js_truthy);
    let mut lines: Vec<String> = Vec::new();
    for (index, spec) in questions.iter().enumerate() {
        let question = escape_inline(str_field(spec, "question"));
        lines.push(format!("> **{}** {question}", t(keys::QUESTION, &[])));
        let options: Vec<String> = spec
            .get("options")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
            .iter()
            .map(|opt| escape_inline(str_field(opt, "label")))
            .filter(|label| !label.is_empty())
            .map(|label| format!("- {label}"))
            .collect();
        if !options.is_empty() {
            lines.push(format!("> {}", options.join("\n> ")));
        }
        let value = match &answers {
            Some(list) => {
                let item = list
                    .iter()
                    .find(|answer| answer.get("question_id") == spec.get("id"))
                    .or_else(|| list.get(index));
                answer_text(spec, item, t)
            }
            None if is_secret_question(spec) => answer_text(spec, None, t),
            None if expired => t(keys::ANSWER_EXPIRED, &[]),
            None => t(keys::ANSWER_NONE, &[]),
        };
        lines.push(format!("> **{}** {value}", t(keys::ANSWER, &[])));
        lines.push(String::new());
    }
    js_trim(&lines.join("\n")).to_owned()
}

pub(super) fn render_worker_group(segment: &Seg, t: Translate<'_>) -> String {
    let workers = segment
        .meta("workerGroup")
        .and_then(|group| group.get("workers"))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let blocks: Vec<String> = workers
        .iter()
        .map(|worker| {
            let title = match str_field(worker, "title") {
                "" => str_field(worker, "id"),
                title => title,
            };
            let title = escape_inline(title);
            let status = worker
                .get("status")
                .map_or_else(|| JS_UNDEFINED.to_owned(), js_string);
            let head = format!("**{}** ({status})", t(keys::SUBAGENT, &[("title", &title)]));
            let answer = js_trim(str_field(worker, "answer"));
            let body = if answer.is_empty() {
                format!("*{}*", t(keys::SUBAGENT_NO_ANSWER, &[]))
            } else {
                safe_markdown_body(answer)
            };
            format!("{head}\n\n{body}")
        })
        .collect();
    blocks.join("\n\n")
}

/// 方案卡片：有合法方案（`plan_id`、`title` 都是字符串）时按历史文本写，否则用正文。
fn render_plan(segment: &Seg) -> Option<String> {
    let plan = segment.meta(plan_segments::META_PLAN).filter(|plan| {
        plan.get("plan_id").is_some_and(Value::is_string)
            && plan.get("title").is_some_and(Value::is_string)
    });
    let text = match plan {
        Some(plan) => plan_segments::history_text(plan),
        None => js_trim(&segment.content).to_owned(),
    };
    (!text.is_empty()).then(|| safe_markdown_body(&text))
}

fn render_assistant_item(item: &AssistantItem<'_>, t: Translate<'_>) -> Option<String> {
    let seg = match item {
        AssistantItem::Tool { call, result } => return Some(render_tool_block(*call, *result, t)),
        AssistantItem::Segment(seg) => *seg,
    };
    match seg.seg_type.as_str() {
        "assistant_final" | "harness_summary" => (!js_trim(&seg.content).is_empty())
            .then(|| safe_markdown_body(js_trim(&strip_definition_blocks(&seg.content)))),
        plan_segments::SEG_PLAN => render_plan(seg),
        "ask_question" => Some(render_ask_question(seg, t)),
        "worker_group" => Some(render_worker_group(seg, t)),
        "tool_permission" => render_tool_permission(seg, t),
        _ => None,
    }
}

fn render_compact(segment: &Seg, original_missing: bool, t: Translate<'_>) -> String {
    if !original_missing {
        return format!("---\n\n*{}*\n\n---", t(keys::COMPACTED, &[]));
    }
    let body = safe_markdown_body(js_trim(&segment.content));
    format!("> {}\n\n{body}", t(keys::SUMMARY_ONLY, &[]))
}

pub(super) fn render_item(item: &ExportItem<'_>, t: Translate<'_>) -> String {
    let parts = match item {
        ExportItem::User(segment) => return render_user(segment, t),
        ExportItem::Compact {
            segment,
            original_missing,
        } => return render_compact(segment, *original_missing, t),
        ExportItem::Assistant(parts) => parts,
    };
    let parts: Vec<String> = parts
        .iter()
        .filter_map(|part| render_assistant_item(part, t))
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        return String::new();
    }
    format!("### {}\n\n{}", t(keys::ASSISTANT, &[]), parts.join("\n\n"))
}
