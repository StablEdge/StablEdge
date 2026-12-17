//! 一轮的帧往哪推、收尾交给谁：[`super::turn::run_turn`] 不再只认一条连接。
//!
//! - 终端自己发起的轮（`turn.send`、专注 runner）推给发起的 [`Connection`]；
//! - 桥外的调用方（手机随行业务层经 [`super::host_api`] 起的一轮）推给它自己的 sink；
//! - 宿主投递环起的轮（[`super::delivery`]）没有发起连接，帧推给 `delivery.watch` 了它的连接。
//!
//! 一轮跑完回一个 [`TurnEnd`]：投递环据此结算（定时轮要分成功、出错、中止、被硬例外拦下）。

use serde_json::Value;

use super::connection::Connection;
use super::protocol::events;
use super::{confirm, secret_cards};
use crate::commands::agent::headless_transcript::{TurnTranscript, SEG_FINAL, SEG_TOOL_RESULT};

/// 一轮的帧与收尾交给谁：终端连接（[`Connection`]）、桥外调用方，或投递轮的观看者。
/// `owned` / `released` / `observe` 默认什么都不做，终端连接用它们在断开时中止自己起的轮次、
/// 按帧登记密钥卡和确认卡并在收尾时放掉。
pub(crate) trait TurnSink: Send + Sync + 'static {
    /// 这一轮的一帧 `agent_stream`（原样）。
    fn frame(&self, frame: Value);
    /// 一轮结束：`{stream_id, thread_id, error, outcome, code, changed}`（同 `turn_end` 推送）。
    fn ended(&self, end: Value);
    fn owned(&self, _stream_id: &str) {}
    fn released(&self, _stream_id: &str) {}
    /// 帧推出去之前看一眼：`frame` 之前调。
    fn observe(&self, _stream_id: &str, _thread_id: &str, _frame: &Value) {}
}

impl TurnSink for Connection {
    fn frame(&self, frame: Value) {
        self.push_event(events::STREAM, frame);
    }

    fn ended(&self, end: Value) {
        self.push_event(events::TURN_END, end);
    }

    fn owned(&self, stream_id: &str) {
        self.own_turn(stream_id);
    }

    fn released(&self, stream_id: &str) {
        self.release_turn(stream_id);
        secret_cards::release(self, Some(stream_id));
        confirm::forget_turn(self, stream_id);
    }

    fn observe(&self, stream_id: &str, thread_id: &str, frame: &Value) {
        secret_cards::observe(self, stream_id, thread_id, frame);
        confirm::observe(self, stream_id, thread_id, frame);
    }
}

/// 宿主投递轮的用户段：落库显示 `display`、段带 `metadata`（`systemOrigin` 等），发给模型的仍是
/// `prepare_turn` 的 `text`。
pub(super) struct SystemInbound {
    pub display: String,
    pub metadata: Value,
}

/// 定时轮摘要最多多少个字符（同前端 `runOutcome.ts`）。
const SUMMARY_MAX_CHARS: usize = 500;
/// 无人值守轮被硬例外拦下时工具结果里的标记（同前端 `runOutcome.ts`）。
const HARD_EXCEPTION_MARK: &str = "[UNATTENDED_HARD_EXCEPTION_BLOCKED]";
const HARD_EXCEPTION_KIND: &str = "kind=";
/// 错误帧的 `type`（同 `tui/src/protocol.rs` 的 `frames`）。
const FRAME_ERROR: &str = "error";

/// 一轮怎么结束的（`turn_end.outcome`、`delivery_turn_ended.outcome`）。
pub(crate) mod outcomes {
    pub(crate) const COMPLETED: &str = "completed";
    pub(crate) const FAILED: &str = "failed";
    pub(crate) const ABORTED: &str = "aborted";
}

/// 这一帧是错误帧时它带的 `code`。
pub(super) fn error_frame_code(frame: &Value) -> Option<&str> {
    let field = |key: &str| frame.get(key).and_then(Value::as_str);
    (field("type") == Some(FRAME_ERROR))
        .then(|| field("code"))
        .flatten()
}

/// 一轮怎么结束的。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct TurnEnd {
    /// 宿主命令报错时的错误码（如 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`）。
    pub command_code: Option<String>,
    /// 给人看的错误（命令报错或流里的错误帧）；`None` 是没出错。
    pub error: Option<String>,
    /// 流里最后一条错误帧带的 `code`。
    pub stream_code: Option<String>,
    /// 用户（或 `turn.abort`）中止了这一轮。
    pub aborted: bool,
    /// 最后一段最终回复，截到 [`SUMMARY_MAX_CHARS`]。
    pub reply: String,
    /// 被拦下的硬例外类别（`kind=` 后面的值，去重、按出现顺序）。
    pub blocked_kinds: Vec<String>,
}

impl TurnEnd {
    pub(super) fn new(
        command_code: Option<String>,
        error: Option<String>,
        stream_code: Option<String>,
        aborted: bool,
        transcript: &TurnTranscript,
    ) -> Self {
        let segments = transcript.segments();
        let reply = segments
            .iter()
            .rev()
            .find(|segment| segment.seg_type == SEG_FINAL)
            .map(|segment| clip(&segment.content))
            .unwrap_or_default();
        let mut blocked_kinds = Vec::new();
        for segment in segments.iter().filter(|s| s.seg_type == SEG_TOOL_RESULT) {
            for kind in hard_exception_kinds(&segment.content) {
                if !blocked_kinds.contains(&kind) {
                    blocked_kinds.push(kind);
                }
            }
        }
        Self {
            command_code,
            error,
            stream_code,
            aborted,
            reply,
            blocked_kinds,
        }
    }

    /// 中止优先，其次看有没有错。
    pub(crate) fn outcome(&self) -> &'static str {
        match (self.aborted, self.error.is_some()) {
            (true, _) => outcomes::ABORTED,
            (false, true) => outcomes::FAILED,
            (false, false) => outcomes::COMPLETED,
        }
    }

    /// 机器可读的错误码：宿主命令的码优先，其次流里错误帧的码。
    pub(crate) fn code(&self) -> Option<&str> {
        self.command_code.as_deref().or(self.stream_code.as_deref())
    }
}

fn clip(text: &str) -> String {
    text.trim().chars().take(SUMMARY_MAX_CHARS).collect()
}

/// 正文里每个 `[UNATTENDED_HARD_EXCEPTION_BLOCKED] kind=<a-z_>` 的类别。
fn hard_exception_kinds(text: &str) -> Vec<String> {
    text.match_indices(HARD_EXCEPTION_MARK)
        .filter_map(|(at, mark)| {
            let rest = text[at + mark.len()..].trim_start();
            let rest = rest.strip_prefix(HARD_EXCEPTION_KIND)?;
            let kind: String = rest
                .chars()
                .take_while(|c| c.is_ascii_lowercase() || *c == '_')
                .collect();
            (!kind.is_empty()).then_some(kind)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn outcome_prefers_abort_and_code_prefers_the_command() {
        let end = |aborted: bool, error: Option<&str>| TurnEnd {
            aborted,
            error: error.map(str::to_owned),
            ..TurnEnd::default()
        };
        assert_eq!(end(true, Some("x")).outcome(), outcomes::ABORTED);
        assert_eq!(end(false, Some("x")).outcome(), outcomes::FAILED);
        assert_eq!(end(false, None).outcome(), outcomes::COMPLETED);
        let mut coded = end(false, Some("x"));
        coded.stream_code = Some("MODEL_RATE_LIMITED".to_owned());
        assert_eq!(coded.code(), Some("MODEL_RATE_LIMITED"));
        coded.command_code = Some("QUOTA_EXCEEDED".to_owned());
        assert_eq!(coded.code(), Some("QUOTA_EXCEEDED"));
    }

    #[test]
    fn only_error_frames_give_a_code() {
        let error = json!({"type": "error", "code": "MODEL_TIMEOUT", "message": "m"});
        assert_eq!(error_frame_code(&error), Some("MODEL_TIMEOUT"));
        assert_eq!(error_frame_code(&json!({"type": "error"})), None);
        assert_eq!(
            error_frame_code(&json!({"type": "text", "code": "x"})),
            None
        );
    }

    #[test]
    fn hard_exception_marks_yield_their_kinds() {
        let text = "x [UNATTENDED_HARD_EXCEPTION_BLOCKED]  kind=delete_files y \
                    [UNATTENDED_HARD_EXCEPTION_BLOCKED]kind=network";
        assert_eq!(hard_exception_kinds(text), vec!["delete_files", "network"]);
        assert!(hard_exception_kinds("[UNATTENDED_HARD_EXCEPTION_BLOCKED] kind=").is_empty());
        assert!(hard_exception_kinds("nothing").is_empty());
    }
}
