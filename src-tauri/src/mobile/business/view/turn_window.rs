//! 对话明细分批加载（配对方案 §6.26）的投影：目录一条（`OutlineItem`）与正文一轮（`Turn`）。
//!
//! 一轮的消息与 `conversation.messages` 用同一套消息投影（[`window_of`]），消息 `id` 一致，
//! `conversation.append.message_id` 能在 `Turn.messages[]` 里找到。旧手机的整窗消息只留最近几轮
//! （[`recent_turns_from`]）。

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use super::budget::{clip_code_points, collapse_space, js_trim};
use super::message_parts::{split_attachments, SplitText};
use super::messages::{window_of, Message, WindowBudget};
use super::types::{seg, ThreadInput, PROCESS_BYTE_BUDGET};
use super::{Segment, Texts, Thread};

/// 目录标题最多多少个码点。
pub const OUTLINE_TITLE_LIMIT: usize = 120;
/// 旧手机整窗消息只带最近几轮。
pub const LEGACY_RECENT_TURNS: usize = 6;
/// 来源：普通提问 / 来信 / 子代理结论 / 其它系统轮（含第 0 轮）。
pub const SOURCE_USER: &str = "user";
pub const SOURCE_PEER: &str = "peer";
pub const SOURCE_SUBAGENT: &str = "subagent";
pub const SOURCE_SYSTEM: &str = "system";
const ATTACHMENT_IMAGE: &str = "image";
const ATTACHMENT_FILE: &str = "file";
const IMAGE_MIME_PREFIX: &str = "image/";
const SOURCE_NAME_JOINER: &str = " · ";

/// 目录一条（§3.1）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OutlineItem {
    pub id: String,
    pub seq: i64,
    pub at: i64,
    pub title: String,
    pub source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_key: Option<String>,
}

/// 算目录一条要的原料（宿主读库得到的一轮起点）。
#[derive(Debug, Clone, Default)]
pub struct OutlineSource<'a> {
    pub id: &'a str,
    pub seq: i64,
    pub at: i64,
    /// 用户段正文（可已截断）。
    pub content: &'a str,
    /// 库里分类出的来源：user / peer / subagent，或其它系统轮的 `systemOrigin`。
    pub source: &'a str,
    pub peer_title: Option<&'a str>,
    pub worker_name: Option<&'a str>,
    pub worker_title: Option<&'a str>,
    pub model_key: Option<&'a str>,
}

fn phone_source(source: &str) -> &'static str {
    match source {
        SOURCE_USER => SOURCE_USER,
        SOURCE_PEER => SOURCE_PEER,
        SOURCE_SUBAGENT => SOURCE_SUBAGENT,
        _ => SOURCE_SYSTEM,
    }
}

/// 目录标题不带附件占位 `<file:{下标}>`（附件只报种类）。
fn title_text(split: &SplitText) -> String {
    (0..split.attachments.len()).fold(split.text.clone(), |text, index| {
        text.replace(&format!("<file:{index}>"), " ")
    })
}

/// 目录一条：去附件 / 引用标记、压空白、截到 [`OUTLINE_TITLE_LIMIT`]；附件只报种类。
pub fn outline_item(from: &OutlineSource<'_>, sizes: &HashMap<String, u64>) -> OutlineItem {
    let split = split_attachments(js_trim(from.content), sizes);
    let image = |mime: &str| mime.starts_with(IMAGE_MIME_PREFIX);
    let attachment = if split.attachments.is_empty() {
        None
    } else if split.attachments.iter().any(|item| image(&item.mime)) {
        Some(ATTACHMENT_IMAGE)
    } else {
        Some(ATTACHMENT_FILE)
    };
    let source = phone_source(from.source);
    // 同桌面导航 `QuestionSourceRow`：子代理是「类型 · 任务标题」，来信是来信对话标题。
    let source_name = match source {
        SOURCE_PEER => from.peer_title.map(str::to_owned),
        SOURCE_SUBAGENT => Some(
            [from.worker_name, from.worker_title]
                .into_iter()
                .flatten()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(SOURCE_NAME_JOINER),
        ),
        _ => None,
    }
    .filter(|name| !name.is_empty());
    OutlineItem {
        id: from.id.to_owned(),
        seq: from.seq,
        at: from.at,
        title: clip_code_points(
            js_trim(&collapse_space(&title_text(&split))),
            OUTLINE_TITLE_LIMIT,
        ),
        source,
        source_name,
        attachment,
        model_key: from
            .model_key
            .filter(|key| !key.is_empty())
            .map(str::to_owned),
    }
}

/// 一轮的头：起点 `turnId`、序号、时刻，以及是否还在跑。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TurnHead {
    pub id: String,
    pub seq: i64,
    pub at: i64,
    pub running: bool,
}

/// 正文一轮（§3.2）。
#[derive(Debug, Clone, Serialize)]
pub struct Turn {
    pub id: String,
    pub seq: i64,
    pub at: i64,
    pub messages: Vec<Message>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub running: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

/// 一轮的消息：`thread.segments` 只含这一轮的段。`budget` 是整轮的字节预算，过程条目最多占
/// 三分之一（不超过整窗的过程预算）；放不下时先合并过程条目、再丢较早的正文，用户段（第一条）
/// 留着，标 `truncated`。
pub fn turn_messages(
    thread: &Thread<'_>,
    sizes: &HashMap<String, u64>,
    budget: usize,
) -> (Vec<Message>, bool) {
    let process = (budget / 3).min(PROCESS_BYTE_BUDGET);
    let window = WindowBudget {
        limit: usize::MAX,
        texts: budget.saturating_sub(process),
        process,
        keep_first: true,
    };
    let ((messages, more), process_cut) = window_of(thread, sizes, window);
    (messages, more || process_cut)
}

/// 正文一轮的 JSON：`input.segments` 只含这一轮的段（呈现提示已算好），预算见 [`turn_messages`]。
pub fn turn_value(
    input: &ThreadInput,
    head: TurnHead,
    env: (Texts, Option<&str>),
    sizes: &HashMap<String, u64>,
    budget: usize,
) -> Value {
    let thread = Thread::with_env(input, env.0, env.1);
    let (messages, truncated) = turn_messages(&thread, sizes, budget);
    let turn = Turn {
        id: head.id,
        seq: head.seq,
        at: head.at,
        messages,
        running: head.running,
        truncated,
    };
    serde_json::to_value(turn).unwrap_or(Value::Null)
}

fn is_turn_start(segment: &Segment) -> bool {
    segment.seg_type == seg::USER || segment.role == seg::USER
}

/// 旧手机整窗只取最近 [`LEGACY_RECENT_TURNS`] 轮：返回倒数第 N 个用户段在 `segments` 里的下标
/// （不足 N 轮为 0，即全取）。同一 `turnId` 连着的几个用户段算一轮（同 bridgeTurns.ts `turnStarts`）。
pub fn recent_turns_from(segments: &[Segment], turns: usize) -> usize {
    let starts: Vec<usize> = (0..segments.len())
        .filter(|&index| {
            let segment = &segments[index];
            let joined = index
                .checked_sub(1)
                .map(|before| &segments[before])
                .is_some_and(|before| is_turn_start(before) && before.turn_id == segment.turn_id);
            is_turn_start(segment) && !joined
        })
        .collect();
    match starts.len().checked_sub(turns) {
        Some(skip) if skip > 0 => starts[skip],
        _ => 0,
    }
}

#[cfg(test)]
#[path = "turn_window_tests.rs"]
mod tests;
