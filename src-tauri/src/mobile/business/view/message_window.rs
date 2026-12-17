//! 手机聊天页的消息窗口（snapshot.ts `messageWindow`）与它的通用形 [`window_of`]：后者也给分批加载的
//! 一轮正文用（`turn_window.rs`，§6.26），两边同一套消息投影，消息 `id` 一致。

use std::collections::HashMap;

use super::budget::{clip, code_points, fit_newest, js_trim, json_bytes, utf16_len};
use super::message_parts::{notice_of, split_attachments, SplitText};
use super::messages::{
    assistant_text, is_assistant_text, is_user_message, thinking_by_message, Message, TextMessage,
    ThinkingChars,
};
use super::process_items::{fit_process, process_turns};
use super::question_history::question_history_of;
use super::turn_window::{recent_turns_from, LEGACY_RECENT_TURNS};
use super::types::{seg, MESSAGES_BYTE_BUDGET, MESSAGE_LIMIT, PROCESS_BYTE_BUDGET, TEXT_LIMIT};
use super::Thread;

/// snapshot.ts `messageWindow`：最近 [`LEGACY_RECENT_TURNS`] 轮里最近 `MESSAGE_LIMIT` 条正文、不超过
/// 字节预算，过程条目按时间穿插（旧手机的整窗，§6.26 兼容）。返回 (消息, 更早的是否没带上)。
pub fn message_window(thread: &Thread<'_>, sizes: &HashMap<String, u64>) -> (Vec<Message>, bool) {
    let budget = WindowBudget {
        limit: MESSAGE_LIMIT,
        texts: MESSAGES_BYTE_BUDGET,
        process: PROCESS_BYTE_BUDGET,
        keep_first: false,
    };
    let from = recent_turns_from(&thread.segments, LEGACY_RECENT_TURNS);
    if from == 0 {
        return window_of(thread, sizes, budget).0;
    }
    let recent = Thread {
        input: thread.input,
        segments: thread.segments[from..].to_vec(),
        texts: thread.texts,
        workspace_root: thread.workspace_root,
    };
    let (messages, _) = window_of(&recent, sizes, budget).0;
    (messages, true)
}

/// 消息窗口的条数与字节预算；`keep_first` 为真时第一条正文（一轮的用户段）裁不掉。
#[derive(Debug, Clone, Copy)]
pub struct WindowBudget {
    pub limit: usize,
    pub texts: usize,
    pub process: usize,
    pub keep_first: bool,
}

/// 全部正文与系统提示 / 提问历史条目（读序），以及各条对应段的序号。
fn text_messages(
    thread: &Thread<'_>,
    sizes: &HashMap<String, u64>,
) -> (Vec<Message>, HashMap<String, i64>) {
    let segments = &thread.segments;
    let thinking = thinking_by_message(segments);
    let mut all: Vec<Message> = Vec::new();
    let mut seq_of: HashMap<String, i64> = HashMap::new();
    for segment in segments {
        let extra = notice_of(thread, segment).or_else(|| question_history_of(thread, segment));
        let message = match extra {
            Some(message) => message,
            None if is_user_message(segment) || is_assistant_text(segment) => {
                let is_user = segment.seg_type == seg::USER;
                let SplitText {
                    text,
                    attachments,
                    quotes,
                } = if is_user {
                    split_attachments(js_trim(&segment.content), sizes)
                } else {
                    SplitText {
                        text: assistant_text(thread, segment),
                        attachments: Vec::new(),
                        quotes: Vec::new(),
                    }
                };
                let thought = thinking.get(&segment.id).map(|t| ThinkingChars {
                    chars: code_points(t),
                });
                Message::Text(TextMessage {
                    id: segment.id.clone(),
                    is_user,
                    truncated: utf16_len(&text) > TEXT_LIMIT,
                    text: clip(&text, TEXT_LIMIT),
                    thinking: if is_user { None } else { Some(thought) },
                    attachments,
                    quotes,
                })
            }
            None => continue,
        };
        seq_of.insert(message.id().to_owned(), segment.seq_no);
        all.push(message);
    }
    (all, seq_of)
}

/// [`message_window`] 的通用形：返回 ((消息, 更早的正文是否没带上), 过程条目是否被合并或丢掉)。
pub fn window_of(
    thread: &Thread<'_>,
    sizes: &HashMap<String, u64>,
    budget: WindowBudget,
) -> ((Vec<Message>, bool), bool) {
    let (all, seq_of) = text_messages(thread, sizes);
    let window = &all[all.len().saturating_sub(budget.limit)..];
    let mut start = fit_newest(window, budget.texts);
    // 第一条裁不掉、放不全时另外加回：它的大小先从正文预算里扣掉，整轮不超预算。
    if budget.keep_first && start > 0 {
        let first = all.first().map_or(0, |message| json_bytes(message) + 1);
        start = fit_newest(window, budget.texts.saturating_sub(first)).max(1);
    }
    let texts = &window[start..];
    let seq = |message: &Message| seq_of.get(message.id()).copied().unwrap_or(0);
    let from_seq = texts.first().map_or(0, seq);
    let turns = process_turns(thread);
    let available: usize = turns.iter().map(Vec::len).sum();
    let process = fit_process(turns, from_seq, budget.process);
    let process_cut = process.len() < available;
    let mut ordered: Vec<(i64, Message)> = texts.iter().map(|m| (seq(m), m.clone())).collect();
    if budget.keep_first && texts.len() < all.len() {
        if let Some(first) = all.first() {
            ordered.push((seq(first), first.clone()));
        }
    }
    ordered.extend(process.into_iter().map(|item| (item.seq, item.message)));
    ordered.sort_by_key(|(seq, _)| *seq);
    let more = texts.len() < all.len();
    let messages = ordered.into_iter().map(|(_, message)| message).collect();
    ((messages, more), process_cut)
}
