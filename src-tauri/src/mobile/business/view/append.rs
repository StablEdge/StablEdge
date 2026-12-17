//! 流式增量 `conversation.append`（bridgeAppend.ts）：对话在跑、有手机打开着、最后一条 Agent 回复
//! 只是末尾变长时，只发新增的那段。`from` 按码点计，与 `thinking.chars` 一致。

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::budget::{code_points, utf16_len};
use super::messages::{assistant_text, is_assistant_text, is_user_message, Message};
use super::types::{seg, APPEND_MAX_BYTES, TEXT_LIMIT};
use super::Thread;

/// bridgeAppend.ts 的 `lastSent` / `running`。
#[derive(Debug, Default)]
pub struct AppendState {
    /// 对话 → 手机手里最后一条消息的 (id, 正文)。
    last_sent: HashMap<String, (String, String)>,
    /// 上次检查时还在跑的对话。
    running: HashSet<String>,
}

impl AppendState {
    /// bridgeAppend.ts `rememberWindow`：整窗推出后记下最后一条；只有没截断的 Agent 正文才可能接着增量。
    pub fn remember_window(&mut self, thread_id: &str, messages: &[Message]) {
        match messages.last().filter(|last| last.appendable()) {
            Some(last) => {
                let sent = (last.id().to_owned(), last.text().to_owned());
                self.last_sent.insert(thread_id.to_owned(), sent);
            }
            None => {
                self.last_sent.remove(thread_id);
            }
        }
    }

    /// bridgeAppend.ts `appendFor`：能只发增量就返回帧体字段（`message_id` / `from` / `text`）并更新记录。
    pub fn append_for(&mut self, thread: &Thread<'_>, viewed: bool) -> Option<Value> {
        if !thread.busy() || !viewed {
            return None;
        }
        let (sent_id, sent_text) = self.last_sent.get(thread.id())?;
        let segment = thread
            .segments
            .iter()
            .rev()
            .find(|segment| is_user_message(segment) || is_assistant_text(segment))?;
        if segment.id != *sent_id || segment.seg_type == seg::USER {
            return None;
        }
        // 与整窗同一口径：图表块换成表格后不再是前缀延长，自然改推整窗。
        let text = assistant_text(thread, segment);
        if utf16_len(&text) > TEXT_LIMIT
            || !text.starts_with(sent_text.as_str())
            || text == *sent_text
        {
            return None;
        }
        let added = &text[sent_text.len()..];
        if added.len() > APPEND_MAX_BYTES {
            return None;
        }
        let body = json!({ "message_id": sent_id, "from": code_points(sent_text), "text": added });
        let sent = (sent_id.clone(), text);
        self.last_sent.insert(thread.id().to_owned(), sent);
        Some(body)
    }

    /// bridgeAppend.ts `runEnded`：记下在跑的对话；返回 true 表示它刚停下（该补推一次整窗）。
    pub fn run_ended(&mut self, thread_id: &str, busy: bool) -> bool {
        if busy {
            self.running.insert(thread_id.to_owned());
            return false;
        }
        self.running.remove(thread_id)
    }
}
