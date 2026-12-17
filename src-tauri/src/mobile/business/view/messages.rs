//! 手机聊天页的消息窗口（snapshot.ts `messageWindow` / `thinkingByMessage`、bridgeView.ts `messagesKey`），
//! 特殊条目（附件、系统提示、提问历史）在 message_parts.rs。

use std::collections::HashMap;

use serde::Serialize;
use serde_json::Value;

use super::budget::{js_trim, truthy, utf16_len};
use super::chart::chart_text_for_mobile;
pub use super::message_window::{message_window, window_of, WindowBudget};
use super::types::seg;
use super::{Segment, Thread};

pub const KIND_THINKING: &str = "thinking";
pub const KIND_TOOL: &str = "tool";
const THINKING_JOINER: &str = "\n\n";

#[derive(Debug, Clone, Serialize)]
pub struct ThinkingChars {
    pub chars: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Quote {
    pub conversation_id: String,
    pub title: String,
}

/// 用户消息 / Agent 回复（snapshot.ts `MobileMessage` 的正文形状）。
#[derive(Debug, Clone, Serialize)]
pub struct TextMessage {
    pub id: String,
    pub is_user: bool,
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    /// 只有 Agent 回复带：`Some(None)` 输出 `null`。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking: Option<Option<ThinkingChars>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Attachment>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub quotes: Vec<Quote>,
}

/// 系统提示（bridgeNotices.ts `NoticeMessage`）；`notice` 由调用方给。
#[derive(Debug, Clone, Serialize)]
pub struct NoticeMessage {
    pub id: String,
    pub is_user: bool,
    pub kind: &'static str,
    pub text: String,
    pub notice: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuestionItem {
    pub question: String,
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QuestionHistory {
    pub state: &'static str,
    pub items: Vec<QuestionItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    pub secret: bool,
}

/// 提问历史（bridgeQuestionHistory.ts `QuestionHistoryMessage`），`text` 恒为空串。
#[derive(Debug, Clone, Serialize)]
pub struct QuestionMessage {
    pub id: String,
    pub is_user: bool,
    pub kind: &'static str,
    pub text: String,
    pub question: QuestionHistory,
}

/// 思考条目（processItems.ts `ProcessItem` kind thinking）。
#[derive(Debug, Clone, Serialize)]
pub struct ThinkingItem {
    pub id: String,
    pub is_user: bool,
    pub text: String,
    pub kind: &'static str,
    pub chars: usize,
}

/// 工具条目；`name: "more"` 的带 `count`。
#[derive(Debug, Clone, Serialize)]
pub struct ToolItem {
    pub id: String,
    pub is_user: bool,
    pub text: String,
    pub kind: &'static str,
    pub name: String,
    pub title: String,
    pub explore: bool,
    pub status: &'static str,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub deliverable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum Message {
    Text(TextMessage),
    Notice(NoticeMessage),
    Question(QuestionMessage),
    Thinking(ThinkingItem),
    Tool(ToolItem),
}

impl Message {
    pub fn id(&self) -> &str {
        match self {
            Self::Text(m) => &m.id,
            Self::Notice(m) => &m.id,
            Self::Question(m) => &m.id,
            Self::Thinking(m) => &m.id,
            Self::Tool(m) => &m.id,
        }
    }

    pub fn text(&self) -> &str {
        match self {
            Self::Text(m) => &m.text,
            Self::Notice(m) => &m.text,
            Self::Question(m) => &m.text,
            Self::Thinking(m) => &m.text,
            Self::Tool(m) => &m.text,
        }
    }

    /// bridgeAppend.ts `rememberWindow`：只有没被截断的 Agent 正文才可能接着增量。
    pub fn appendable(&self) -> bool {
        matches!(self, Self::Text(m) if !m.is_user && !m.truncated)
    }

    /// bridgeView.ts `messagesKey` 的状态位：工具状态 / 提问状态的首字母。
    fn state_mark(&self) -> Option<char> {
        match self {
            Self::Tool(m) => m.status.chars().next(),
            Self::Question(m) => m.question.state.chars().next(),
            _ => None,
        }
    }
}

/// snapshot.ts `isUserMessage`：用户自己发的（系统唤醒轮、跨对话来信不算）。
pub fn is_user_message(segment: &Segment) -> bool {
    segment.seg_type == seg::USER
        && !truthy(segment.meta("systemOrigin"))
        && !truthy(segment.meta("peerMessages"))
}

/// snapshot.ts `isAssistantText`。
pub fn is_assistant_text(segment: &Segment) -> bool {
    segment.seg_type == seg::ASSISTANT_FINAL && !js_trim(&segment.content).is_empty()
}

/// Agent 正文的手机版（messageAttachments.ts L151 `splitMessage` 的非用户分支）：有呈现提示用提示，
/// 没有就现算 `chartTextForSurface(content.trim(), "mobile")`（chart.rs）。
pub fn assistant_text(thread: &Thread<'_>, segment: &Segment) -> String {
    thread
        .hint(&segment.id)
        .and_then(|hint| hint.text.clone())
        .unwrap_or_else(|| chart_text_for_mobile(js_trim(&segment.content)))
}

/// snapshot.ts `thinkingByMessage`：每条 Agent 回复前的思考全文；相邻分片直接拼，隔开的用空行连接。
pub fn thinking_by_message(segments: &[Segment]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut parts: Vec<String> = Vec::new();
    let mut joined = false;
    for segment in segments {
        if segment.seg_type == seg::THINKING {
            match parts.last_mut() {
                Some(last) if joined => last.push_str(&segment.content),
                _ => parts.push(segment.content.clone()),
            }
            joined = true;
            continue;
        }
        if segment.seg_type == seg::THINKING_BLOCKS {
            continue;
        }
        joined = false;
        if segment.seg_type == seg::USER {
            parts.clear();
        } else if is_assistant_text(segment) {
            let kept: Vec<&str> = parts
                .iter()
                .map(|p| js_trim(p))
                .filter(|p| !p.is_empty())
                .collect();
            if !kept.is_empty() {
                out.insert(segment.id.clone(), kept.join(THINKING_JOINER));
            }
            parts.clear();
        }
    }
    out
}

/// bridgeView.ts `messagesKey`：消息列表的指纹，变了才重推。
pub fn messages_key(messages: &[Message]) -> String {
    let states: String = messages.iter().filter_map(Message::state_mark).collect();
    let last = messages.last();
    let id = last.map_or("", Message::id);
    let length = last.map_or(0, |message| utf16_len(message.text()));
    format!("{}:{id}:{length}:{states}", messages.len())
}
