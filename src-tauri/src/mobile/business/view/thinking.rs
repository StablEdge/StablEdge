//! 思考内容（bridgeThinking.ts）：`message.thinking` 的全文裁剪与 `phase.tail`。

use std::collections::HashMap;

use super::budget::{code_point_suffix, code_points, js_trim, js_trim_start};
use super::messages::thinking_by_message;
use super::phase::{Phase, PHASE_THINKING};
use super::process_items::thinking_run_text;
use super::snapshot::Conversation;
use super::types::{seg, ThreadInput, PHASE_MIN_INTERVAL_MS, TAIL_CHARS, THINKING_MAX_BYTES};
use super::{Segment, Thread};

const BOLD_MARK: &str = "**";
const CODE_MARK: char = '`';
const HEADING_MARK: char = '#';
const HEADING_MAX_MARKS: usize = 6;
/// JS 多行 `^` 认的行结束符（ECMAScript `LineTerminator`）。
const JS_LINE_TERMINATORS: &[char] = &['\n', '\r', '\u{2028}', '\u{2029}'];

/// 行首的 `#{1,6}\s+` 匹配到的结尾；7 个及以上 `#` 时正则回溯后后面仍是 `#`，不匹配。
fn heading_end(text: &str) -> Option<&str> {
    let after = text.trim_start_matches(HEADING_MARK);
    let marks = text.len() - after.len();
    if marks == 0 || marks > HEADING_MAX_MARKS {
        return None;
    }
    let body = js_trim_start(after);
    (body.len() < after.len()).then_some(body)
}

/// 与桌面 ThinkingTailPreview 一样去掉 Markdown 记号：`text.replace(/\*\*|`+|^#{1,6}\s+/gm, "")`。
/// 手写扫描而不用 Rust 正则：JS 多行 `^` 在 `\n`、`\r`、U+2028、U+2029 之后都算行首，Rust 的
/// `(?m)` 只认 `\n`（CRLF 模式也不认 U+2028/9）。三个分支首字符各不相同，逐位置试与正则的
/// 最左优先等价；行首按原文里前一个字符判断（含被上一次匹配吃掉的空白）。
fn strip_markdown_marks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut line_start = true;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let matched = if let Some(after) = rest.strip_prefix(BOLD_MARK) {
            Some(after)
        } else if c == CODE_MARK {
            Some(rest.trim_start_matches(CODE_MARK))
        } else if line_start {
            heading_end(rest)
        } else {
            None
        };
        let after = match matched {
            Some(after) => after,
            None => {
                out.push(c);
                &rest[c.len_utf8()..]
            }
        };
        let consumed = rest.get(..rest.len() - after.len()).unwrap_or_default();
        line_start = consumed
            .chars()
            .next_back()
            .is_some_and(|last| JS_LINE_TERMINATORS.contains(&last));
        rest = after;
    }
    out
}

/// bridgeThinking.ts `clipUtf8`：按 UTF-8 字节从开头截，不切断字符；返回 (正文, 是否截了)。
pub fn clip_utf8(text: &str, max_bytes: usize) -> (String, bool) {
    if text.len() <= max_bytes {
        return (text.to_owned(), false);
    }
    let mut end = 0;
    for (index, c) in text.char_indices() {
        if index + c.len_utf8() > max_bytes {
            break;
        }
        end = index + c.len_utf8();
    }
    (text[..end].to_owned(), true)
}

/// `message.thinking`（bridgeThinking.ts `handleThinking`）：`message_id` 是 Agent 回复（它之前的
/// 全部思考）或思考条目（只这一段）。对话里没有这一段返回 `None`（TS 回 NOT_FOUND）。
pub fn thinking_text(thread: &ThreadInput, message_id: &str) -> Option<(String, bool)> {
    let segments = Thread::new(thread).segments;
    if !segments.iter().any(|segment| segment.id == message_id) {
        return None;
    }
    let text = thinking_by_message(&segments)
        .remove(message_id)
        .or_else(|| thinking_run_text(&segments, message_id))
        .unwrap_or_default();
    Some(clip_utf8(&text, THINKING_MAX_BYTES))
}

/// bridgeThinking.ts `thinkingTail`：尾部连续 thinking 段的最后 `TAIL_CHARS` 个码点。
pub fn thinking_tail(segments: &[Segment]) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for segment in segments.iter().rev() {
        if segment.seg_type == seg::THINKING_BLOCKS {
            continue;
        }
        if segment.seg_type != seg::THINKING {
            break;
        }
        parts.push(&segment.content);
    }
    let text: String = parts.into_iter().rev().collect();
    let stripped = strip_markdown_marks(&text);
    let plain = js_trim(&stripped);
    if plain.is_empty() {
        return None;
    }
    if code_points(plain) > TAIL_CHARS {
        return Some(js_trim_start(code_point_suffix(plain, TAIL_CHARS)).to_owned());
    }
    Some(plain.to_owned())
}

/// bridgeThinking.ts 的 `sentTail` / `tailHeld`。
#[derive(Debug, Default)]
pub struct TailState {
    sent: HashMap<String, (Option<String>, i64)>,
    held: bool,
}

/// 一条 `conversation.delta` 的去向：`None` 为广播。
pub type DeltaTarget = (Option<String>, Conversation);

impl TailState {
    /// bridgeThinking.ts `gatedTail`：思考结束（`None`）不压，内容变化 1 秒最多一次。
    fn gated(&mut self, thread_id: &str, next: Option<String>, now: i64) -> Option<String> {
        if let Some((tail, at)) = self.sent.get(thread_id) {
            if *tail == next {
                return next;
            }
            if next.is_some() && tail.is_some() && now - at < PHASE_MIN_INTERVAL_MS {
                self.held = true;
                return tail.clone();
            }
        }
        self.sent.insert(thread_id.to_owned(), (next.clone(), now));
        next
    }

    /// bridgeThinking.ts `takeTailHeld`：读取后清零。
    pub fn take_held(&mut self) -> bool {
        std::mem::take(&mut self.held)
    }

    /// bridgeThinking.ts `deltaTargets`：没人看时摘要变了就广播；有人看时看的手机拿带 tail 的版本
    /// （tail 变了也发），其余在线手机只在摘要变了时拿不带 tail 的版本。
    ///
    /// 观看者按 `online` 的顺序列出（TS 按 `viewing` 的插入顺序；输入是无序表，见报告）。
    pub fn delta_targets(
        &mut self,
        conversation: &Conversation,
        changed: bool,
        online: &[String],
        viewing: &HashMap<String, String>,
        segments: &[Segment],
        now: i64,
    ) -> Vec<DeltaTarget> {
        let watchers: Vec<&String> = online
            .iter()
            .filter(|device| viewing.get(*device) == Some(&conversation.id))
            .collect();
        if watchers.is_empty() {
            self.sent.remove(&conversation.id);
            return if changed {
                vec![(None, conversation.clone())]
            } else {
                Vec::new()
            };
        }
        let thinking = conversation
            .phase
            .as_ref()
            .is_some_and(|phase| phase.kind == PHASE_THINKING);
        let raw = if thinking {
            thinking_tail(segments)
        } else {
            None
        };
        let before = self
            .sent
            .get(&conversation.id)
            .and_then(|(tail, _)| tail.clone());
        let tail = self.gated(&conversation.id, raw, now);
        let mut with_tail = conversation.clone();
        if let (Some(text), Some(phase)) = (&tail, &conversation.phase) {
            with_tail.phase = Some(Phase {
                tail: Some(text.clone()),
                ..phase.clone()
            });
        }
        let mut targets = Vec::new();
        if changed {
            for device in online.iter().filter(|device| !watchers.contains(device)) {
                targets.push((Some(device.clone()), conversation.clone()));
            }
        }
        if changed || tail != before {
            for device in watchers {
                targets.push((Some(device.clone()), with_tail.clone()));
            }
        }
        targets
    }
}
