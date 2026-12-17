//! `agent_send_message` 的开始 / 结束日志：每条流各打一行开始、一行结束，
//! 线上排查串流时可以按 thread / stream 前缀把一轮的起止对上。
//!
//! id 只记前缀（[`sse::LOG_ID_PREFIX_CHARS`]），不整串落盘。

use super::constants::sse;

/// 流结束原因，写进结束日志的 `reason` 字段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StreamEndReason {
    Done,
    Aborted,
    Error,
}

impl StreamEndReason {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Aborted => "aborted",
            Self::Error => "error",
        }
    }
}

/// 取 id 的前若干个字符（按字符切，不会劈开多字节字符）。
pub(super) fn id_prefix(id: &str) -> &str {
    match id.char_indices().nth(sse::LOG_ID_PREFIX_CHARS) {
        Some((index, _)) => &id[..index],
        None => id,
    }
}

pub(super) fn log_stream_start(generation: u64, thread_id: &str, stream_id: &str) {
    tracing::info!(
        "Streaming message to sidecar generation {}: thread={} stream={}",
        generation,
        id_prefix(thread_id),
        id_prefix(stream_id)
    );
}

/// 观察转发出去的帧，记下终止帧给出的结局；宿主取消与命令失败在 `finish` 时补判。
#[derive(Debug, Default)]
pub(super) struct StreamEndLog {
    terminal: Option<StreamEndReason>,
}

impl StreamEndLog {
    pub(super) fn observe(&mut self, event: &serde_json::Value) {
        let ty = event.get(sse::TYPE_FIELD).and_then(|value| value.as_str());
        let reason = event
            .get(sse::REASON_FIELD)
            .and_then(|value| value.as_str());
        self.terminal = match ty {
            Some(sse::DONE_TYPE) if reason == Some(sse::ABORTED_REASON) => {
                Some(StreamEndReason::Aborted)
            }
            Some(sse::DONE_TYPE) => Some(StreamEndReason::Done),
            Some(sse::ERROR_TYPE) => Some(StreamEndReason::Error),
            _ => self.terminal,
        };
    }

    /// 宿主取消优先；其次是终止帧；都没有（EOF / 读流失败 / 命令出错）记为 error。
    pub(super) fn reason(&self, host_aborted: bool) -> StreamEndReason {
        if host_aborted {
            return StreamEndReason::Aborted;
        }
        self.terminal.unwrap_or(StreamEndReason::Error)
    }

    pub(super) fn finish(&self, thread_id: &str, stream_id: &str, host_aborted: bool) {
        log_stream_end(thread_id, stream_id, self.reason(host_aborted));
    }
}

pub(super) fn log_stream_end(thread_id: &str, stream_id: &str, reason: StreamEndReason) {
    tracing::info!(
        "Stream ended: thread={} stream={} reason={}",
        id_prefix(thread_id),
        id_prefix(stream_id),
        reason.as_str()
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn id_prefix_truncates_by_chars() {
        assert_eq!(id_prefix("short"), "short");
        let long = "stream-abcdefghijklmnopqrstuvwxyz";
        assert_eq!(id_prefix(long).chars().count(), sse::LOG_ID_PREFIX_CHARS);
        assert!(long.starts_with(id_prefix(long)));
        let wide = "线程".repeat(20);
        assert_eq!(id_prefix(&wide).chars().count(), sse::LOG_ID_PREFIX_CHARS);
    }

    #[test]
    fn end_reason_follows_terminal_frames() {
        let mut log = StreamEndLog::default();
        assert_eq!(log.reason(false), StreamEndReason::Error);
        log.observe(&serde_json::json!({"type": "token", "content": "x"}));
        assert_eq!(log.reason(false), StreamEndReason::Error);
        log.observe(&serde_json::json!({"type": "done"}));
        assert_eq!(log.reason(false), StreamEndReason::Done);
        assert_eq!(log.reason(true), StreamEndReason::Aborted);
    }

    #[test]
    fn end_reason_maps_aborted_done_and_error() {
        let mut aborted = StreamEndLog::default();
        aborted.observe(&serde_json::json!({"type": "done", "reason": "aborted"}));
        assert_eq!(aborted.reason(false), StreamEndReason::Aborted);
        let mut errored = StreamEndLog::default();
        errored.observe(&serde_json::json!({"type": "error", "message": "boom"}));
        assert_eq!(errored.reason(false), StreamEndReason::Error);
        assert_eq!(StreamEndReason::Done.as_str(), "done");
        assert_eq!(StreamEndReason::Aborted.as_str(), "aborted");
        assert_eq!(StreamEndReason::Error.as_str(), "error");
    }
}
