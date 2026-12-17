//! 消息窗口里的系统提示（src/features/mobile-companion/bridgeNotices.ts）：桌面画成系统提示行而不是
//! 用户气泡的用户段——子代理结论 / 提问送达、跨对话来信、问题表回答回传、插件继续及其它
//! `systemOrigin`。判定照桌面 `isSystemTurn`（chat/system-turn/systemTurn.ts），文案按宿主语言取。

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::budget::JS_SPACE_CLASS;
use super::budget::{clip_code_points, code_points, collapse_space, js_trim, str_of, truthy};
use super::phone_text::{clause_joiner, labeled, list_joiner, phone_text, quoted};
use super::types::{seg, NoticeHint};
use super::wake::{is_subagent_wake_text, parse_subagent_wake, WakeEntry};
use super::{Segment, Texts};

/// bridgeNotices.ts L22-30 的上限（码点）。
const NOTICE_TEXT_LIMIT: usize = 120;
const NOTICE_ENTRY_BODY_LIMIT: usize = 1500;
const NOTICE_TOTAL_BODY_LIMIT: usize = 4000;
const NOTICE_ITEM_LIMIT: usize = 10;
const NOTICE_BODY_LIMIT: usize = 600;
const SOURCE_SUBAGENT: &str = "subagent";
const SOURCE_PEER: &str = "peer";
const SOURCE_ANSWER: &str = "answer";
const SOURCE_PLUGIN: &str = "plugin";
const SOURCE_GENERIC: &str = "generic";
/// systemTurn.ts L17 `SYSTEM_TURN_SOURCE` 里只用来区分「不是 generic」的两种。
const SOURCE_QUESTION: &str = "question";
const SOURCE_SCHEDULE: &str = "schedule";
/// `systemOrigin` 原值（peer-inbox/constants.ts、plugin-control/constants.ts、
/// subagentWakeText.ts、platform/threadQuestionCommands.ts）。
const ORIGIN_PEER_MESSAGE: &str = "peer_message";
const ORIGIN_PLUGIN_RESUME: &str = "plugin_resume";
const ORIGIN_SUBAGENT_RESULTS: &str = "subagent_results";
const ORIGIN_QUESTION_ANSWER: &str = "question_answer";
/// chat/system-turn/constants.ts `SYSTEM_ORIGIN_SCHEDULED_TASK`。
const ORIGIN_SCHEDULED_TASK: &str = "scheduled_task";
/// userSegmentProjection.ts L12-14 `ATTACHMENT_META_KEYS`。
const ATTACHMENT_META_KEYS: &[&str] = &["imageAttachments", "image_attachments"];
/// peerMessages.ts L33 `MARKDOWN_LINE_PREFIX`（`\s` 按 JS 的空白，`\d` 只认 ASCII 数字）。
fn markdown_line_prefix() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let s = JS_SPACE_CLASS;
        let pattern = format!(r"^{s}*(?:#{{1,6}}{s}+|[-*+]{s}+|>{s}*|[0-9]+\.{s}+)");
        Regex::new(&pattern).expect("markdown prefix pattern is valid")
    })
}

/// bridgeNotices.ts L69 `flat`。
fn flat(text: &str) -> String {
    js_trim(&collapse_space(text)).to_owned()
}

/// bridgeNotices.ts L72 `clipChars`：（裁后文字，是否裁了）。
fn clip_chars(text: &str, limit: usize) -> (String, bool) {
    let truncated = code_points(js_trim(text)) > limit;
    (clip_code_points(text, limit), truncated)
}

/// bridgeNotices.ts L78 `clipLine`。
fn clip_line(text: &str, limit: usize) -> String {
    clip_code_points(&flat(text), limit)
}

/// bridgeNotices.ts L80 `originOf`：非空字符串才算。
fn origin_of(segment: &Segment) -> Option<&str> {
    segment
        .meta("systemOrigin")
        .and_then(Value::as_str)
        .filter(|origin| !origin.is_empty())
}

/// userSegmentProjection.ts L17 `segmentHasAttachments`。
fn has_attachments(segment: &Segment) -> bool {
    ATTACHMENT_META_KEYS.iter().any(|key| {
        let value = segment.meta(key).and_then(Value::as_array);
        value.is_some_and(|items| !items.is_empty())
    })
}

/// bridgeNotices.ts L89 `isSystemNotice`：带 origin / 来信，或桌面 `isSystemTurn`
/// （systemTurn.ts L39：唤醒标记开头，或既没有正文也没有附件）。
pub fn is_system_notice(segment: &Segment) -> bool {
    if segment.seg_type != seg::USER {
        return false;
    }
    if origin_of(segment).is_some() || truthy(segment.meta("peerMessages")) {
        return true;
    }
    if is_subagent_wake_text(&segment.content) {
        return true;
    }
    js_trim(&segment.content).is_empty() && !has_attachments(segment)
}

/// bridgeNotices.ts L101 `bodyBudget`：单条 ≤ 1500、合计 ≤ 4000 码点，依次分配。
struct BodyBudget {
    left: usize,
}

impl BodyBudget {
    fn new() -> Self {
        Self {
            left: NOTICE_TOTAL_BODY_LIMIT,
        }
    }

    fn take(&mut self, raw: &str) -> (String, bool) {
        let text = js_trim(raw);
        if text.is_empty() {
            return (String::new(), false);
        }
        if self.left == 0 {
            return (String::new(), true);
        }
        let (body, truncated) = clip_chars(text, NOTICE_ENTRY_BODY_LIMIT.min(self.left));
        self.left = self.left.saturating_sub(code_points(&body));
        (body, truncated)
    }
}

fn insert_flag(item: &mut Map<String, Value>, key: &str, flag: bool) {
    if flag {
        item.insert(key.to_owned(), Value::Bool(true));
    }
}

fn insert_text(item: &mut Map<String, Value>, key: &str, text: String) {
    if !text.is_empty() {
        item.insert(key.to_owned(), Value::String(text));
    }
}

/// bridgeNotices.ts L113 `entryLabel`。
fn entry_label(texts: Texts, entry: &WakeEntry) -> String {
    let group = if entry.terminal {
        "terminalStatus"
    } else {
        "status"
    };
    phone_text(texts, &format!("worker.bg.{group}.{}", entry.status), &[])
}

/// bridgeNotices.ts L117 `subagentNotice`。
fn subagent_notice(texts: Texts, entries: &[WakeEntry]) -> (String, Value) {
    let mut budget = BodyBudget::new();
    let items: Vec<Value> = entries
        .iter()
        .take(NOTICE_ITEM_LIMIT)
        .map(|entry| {
            let (body, truncated) = budget.take(&entry.body);
            let mut item = Map::new();
            item.insert("name".into(), json!(entry.name));
            item.insert("title".into(), json!(entry.title));
            item.insert("status".into(), json!(entry.status));
            insert_text(&mut item, "elapsed", entry.elapsed.clone());
            item.insert("terminal".into(), json!(entry.terminal));
            insert_text(&mut item, "body", body);
            insert_flag(&mut item, "truncated", truncated);
            Value::Object(item)
        })
        .collect();
    let lines: Vec<String> = entries
        .iter()
        .map(|entry| {
            let rest = format!("{}{}", entry.name, quoted(texts, &entry.title));
            labeled(texts, &entry_label(texts, entry), &rest)
        })
        .collect();
    let notice = json!({ "source": SOURCE_SUBAGENT, "entries": items });
    (lines.join(clause_joiner(texts)), notice)
}

/// peerMessages.ts L10 `isPeerMessageView` 通过的来信。
fn peer_messages(raw: Option<&Value>) -> Vec<&Map<String, Value>> {
    let items = raw.and_then(Value::as_array).into_iter().flatten();
    items
        .filter_map(Value::as_object)
        .filter(|message| {
            let text = |key: &str| message.get(key).is_some_and(Value::is_string);
            let reply = message.get("in_reply_to");
            text("id")
                && text("from_thread_id")
                && text("body")
                && matches!(reply, None | Some(Value::Null | Value::String(_)))
        })
        .collect()
}

/// peerMessages.ts L36 `peerPreview`：正文第一行非空文字，去掉行首的 Markdown 块标记。
fn peer_preview(body: &str) -> String {
    let line = body.split('\n').find(|line| !js_trim(line).is_empty());
    let stripped = markdown_line_prefix().replacen(line.unwrap_or(""), 1, "");
    js_trim(&stripped).to_owned()
}

/// bridgeNotices.ts L161 `withBody`。
fn with_body(notice: &mut Map<String, Value>, content: &str) {
    let (body, _) = clip_chars(content, NOTICE_BODY_LIMIT);
    insert_text(notice, "body", body);
}

/// bridgeNotices.ts L137 `peerNotice`。
fn peer_notice(texts: Texts, segment: &Segment) -> (String, Value) {
    let mut budget = BodyBudget::new();
    let messages = peer_messages(segment.meta("peerMessages"));
    let peers: Vec<Value> = messages
        .iter()
        .take(NOTICE_ITEM_LIMIT)
        .map(|message| {
            let body_raw = str_of(message.get("body"));
            let (body, truncated) = budget.take(body_raw);
            let mut item = Map::new();
            item.insert(
                "from_thread_id".into(),
                json!(str_of(message.get("from_thread_id"))),
            );
            insert_text(
                &mut item,
                "from_title",
                flat(str_of(message.get("from_title"))),
            );
            item.insert("reply".into(), json!(truthy(message.get("in_reply_to"))));
            let preview = clip_line(&peer_preview(body_raw), NOTICE_TEXT_LIMIT);
            item.insert("preview".into(), json!(preview));
            item.insert("body".into(), json!(body));
            insert_flag(&mut item, "truncated", truncated);
            Value::Object(item)
        })
        .collect();
    let unknown = phone_text(texts, "systemTurn.peerUnknown", &[]);
    let mut titles: Vec<String> = Vec::new();
    for message in &messages {
        let title = flat(str_of(message.get("from_title")));
        let title = if title.is_empty() {
            unknown.clone()
        } else {
            title
        };
        if !titles.contains(&title) {
            titles.push(title);
        }
    }
    let fallback = if titles.is_empty() {
        unknown
    } else {
        titles.join(list_joiner(texts))
    };
    let empty = peers.is_empty();
    let mut notice = Map::new();
    notice.insert("source".into(), json!(SOURCE_PEER));
    notice.insert("peers".into(), Value::Array(peers));
    // 标了来信但解析不出（格式不对）：与桌面一样退回原文。
    if empty {
        with_body(&mut notice, &segment.content);
    }
    let badge = phone_text(texts, "peer.badge", &[]);
    (labeled(texts, &badge, &fallback), Value::Object(notice))
}

/// questionModel.ts L143 `questionNosOf`：有一项不合法就整体当没有。
fn question_nos(raw: Option<&Value>) -> Vec<&str> {
    let Some(Value::Array(items)) = raw else {
        return Vec::new();
    };
    let nos: Option<Vec<&str>> = items
        .iter()
        .map(|item| match item {
            Value::Object(record) => record
                .get("no")
                .and_then(Value::as_str)
                .filter(|no| !no.is_empty()),
            _ => None,
        })
        .collect();
    nos.unwrap_or_default()
}

/// bridgeNotices.ts L167 `plainNotice`。
fn plain_notice(texts: Texts, segment: &Segment, source: &str) -> (String, Value) {
    let mut notice = Map::new();
    notice.insert("source".into(), json!(source));
    with_body(&mut notice, &segment.content);
    let label = || phone_text(texts, "systemTurn.label", &[]);
    let text = match source {
        SOURCE_ANSWER => {
            let nos = question_nos(segment.meta("questionAnswers"));
            if nos.is_empty() {
                label()
            } else {
                let joined = nos.join(list_joiner(texts));
                phone_text(texts, "masterSlave.question.answerTag", &[("no", &joined)])
            }
        }
        SOURCE_PLUGIN => phone_text(texts, "systemTurn.pluginTitle", &[]),
        _ => label(),
    };
    (text, Value::Object(notice))
}

/// systemTurn.ts L48-65 `sourceOf`：先看 origin，旧数据没记 origin 时看正文开头的送达标记。
fn turn_source(origin: Option<&str>, content: &str) -> &'static str {
    match origin {
        Some(ORIGIN_PEER_MESSAGE) => SOURCE_PEER,
        Some(ORIGIN_PLUGIN_RESUME) => SOURCE_PLUGIN,
        Some(ORIGIN_SUBAGENT_RESULTS) => SOURCE_SUBAGENT,
        Some(ORIGIN_QUESTION_ANSWER) => SOURCE_QUESTION,
        Some(ORIGIN_SCHEDULED_TASK) => SOURCE_SCHEDULE,
        _ if is_subagent_wake_text(content) => SOURCE_SUBAGENT,
        _ => SOURCE_GENERIC,
    }
}

/// bridgeNotices.ts L188 `noticeOf`：系统提示的兜底一句与结构化内容；不是系统提示为 `None`。
pub fn notice_hint(segment: &Segment, texts: Texts) -> Option<NoticeHint> {
    if !is_system_notice(segment) {
        return None;
    }
    let origin = origin_of(segment);
    let source = turn_source(origin, &segment.content);
    let (text, notice) = if truthy(segment.meta("peerMessages")) || source == SOURCE_PEER {
        peer_notice(texts, segment)
    } else if source == SOURCE_SUBAGENT {
        let entries = parse_subagent_wake(&segment.content);
        // 解析不出唤醒条目（格式变了等）：按 generic 发原文。
        if entries.is_empty() {
            plain_notice(texts, segment, SOURCE_GENERIC)
        } else {
            subagent_notice(texts, &entries)
        }
    } else if origin == Some(ORIGIN_QUESTION_ANSWER) {
        plain_notice(texts, segment, SOURCE_ANSWER)
    } else if origin == Some(ORIGIN_PLUGIN_RESUME) || source == SOURCE_PLUGIN {
        plain_notice(texts, segment, SOURCE_PLUGIN)
    } else {
        plain_notice(texts, segment, SOURCE_GENERIC)
    };
    Some(NoticeHint {
        text: clip_line(&text, NOTICE_TEXT_LIMIT),
        notice,
    })
}
