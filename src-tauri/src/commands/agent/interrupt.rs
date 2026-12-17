//! 一轮没有正常结束时留下的中断记录：采集、落库、随下一次请求下发（方案 §5.5）。
//!
//! 阶段与原因都从宿主转发的帧里推断：`tool_start` 之后没等到 `tool_result` 说明工具已启动、
//! 结果未返回；错误帧按错误码与上游状态分类；用户停止由停止命令带来原因。

use std::path::Path;

use rusqlite::Connection;
use serde_json::Value;

use crate::storage::db::turn_interrupt::{self, InterruptRecord};

use super::constants::sse;
pub(crate) use super::stop_reason::{
    note_stop_reason, StopReason, REASON_USER_INSERT, REASON_USER_STOP,
};
use super::stop_reason::{take_stop_reason, REASON_APP_EXIT};

const REASON_QUOTA_EXHAUSTED: &str = "quota_exhausted";
const REASON_UPSTREAM_ERROR: &str = "upstream_error";
const REASON_NETWORK: &str = "network";
const REASON_TIMEOUT: &str = "timeout";
const REASON_STEP_LIMIT: &str = "step_limit";
const REASON_INTERNAL_ERROR: &str = "internal_error";

const STAGE_GENERATING: &str = "generating";
const STAGE_TOOL: &str = "tool";
const TOOLS_MAX: usize = 3;
const DETAIL_MAX_CHARS: usize = 120;
/// LangGraph 步数用尽时的异常文本前缀（`GraphRecursionError`）。
const STEP_LIMIT_PREFIX: &str = "Recursion limit";

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

fn clip(text: &str) -> String {
    text.trim().chars().take(DETAIL_MAX_CHARS).collect()
}

/// 上一轮留下的记录在本次请求里要不要下发，以及本轮若再中断该记"此前已连续中断几次"。
///
/// 只有历史以被中断的那一轮结尾时才下发；仍是 `running` 的行说明那一轮跑到一半应用就退出了。
fn pending_delivery(
    stored: Option<turn_interrupt::StoredTurn>,
    history_tail_turn_id: Option<&str>,
) -> (Option<InterruptRecord>, u32) {
    let Some(stored) = stored else {
        return (None, 0);
    };
    if history_tail_turn_id != Some(stored.assistant_turn_id.as_str()) {
        return (None, 0);
    }
    let mut record = stored.record;
    if stored.running {
        record.reason = REASON_APP_EXIT.to_string();
    }
    let prior = record.prior_interrupts + 1;
    (Some(record), prior)
}

fn classify_error(event: &Value) -> (&'static str, Option<u16>, String) {
    let text = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or_default();
    let code = text("code");
    let detail = Some(text("detail"))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| text(sse::MESSAGE_FIELD));
    let status = |key: &str| {
        event
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|value| u16::try_from(value).ok())
            .filter(|value| *value >= 400)
    };
    let upstream = status("upstream_http_status").or_else(|| status("status"));
    let reason = if code == "QUOTA_EXHAUSTED" {
        REASON_QUOTA_EXHAUSTED
    } else if detail.starts_with(STEP_LIMIT_PREFIX) {
        REASON_STEP_LIMIT
    } else if code.contains("TIMEOUT") || matches!(upstream, Some(408 | 504)) {
        REASON_TIMEOUT
    } else if code.contains("DISCONNECT") {
        REASON_NETWORK
    } else if upstream.is_some() {
        REASON_UPSTREAM_ERROR
    } else {
        REASON_INTERNAL_ERROR
    };
    (reason, upstream, clip(detail))
}

/// 跟踪一轮流的阶段并在结束时写下结局。自带一条 `user.db` 连接，写失败只记日志。
pub(crate) struct TurnTracker {
    pub(super) conn: Option<Connection>,
    pub(super) thread_id: String,
    pub(super) turn_id: String,
    pub(super) stream_id: String,
    pub(super) record: InterruptRecord,
    pub(super) open_tools: Vec<(String, String)>,
    pub(super) thinking: bool,
    pub(super) outcome: Option<(&'static str, Option<u16>, String)>,
    pub(super) sidecar_aborted: bool,
    pub(super) completed: bool,
}

impl TurnTracker {
    /// 读出上一轮的记录决定是否下发，再把本轮登记为进行中。返回跟踪器与要下发的记录。
    pub(crate) fn start(
        user_root: &Path,
        thread_id: &str,
        turn_id: &str,
        stream_id: &str,
        history_tail_turn_id: Option<&str>,
    ) -> (Self, Option<InterruptRecord>) {
        let conn = crate::storage::db::open_user_db(user_root)
            .map_err(|e| tracing::warn!(error = %e, "turn interrupt db unavailable"))
            .ok();
        let stored = conn
            .as_ref()
            .and_then(|conn| turn_interrupt::get(conn, thread_id).ok().flatten());
        let (delivery, prior_interrupts) = pending_delivery(stored, history_tail_turn_id);
        let tracker = Self {
            conn,
            thread_id: thread_id.to_string(),
            turn_id: turn_id.to_string(),
            stream_id: stream_id.to_string(),
            record: InterruptRecord {
                prior_interrupts,
                at_ms: now_ms(),
                ..InterruptRecord::default()
            },
            open_tools: Vec::new(),
            thinking: false,
            outcome: None,
            sidecar_aborted: false,
            completed: false,
        };
        tracker.write(turn_interrupt::begin);
        (tracker, delivery)
    }

    pub(crate) fn observe(&mut self, event: &Value) {
        let text = |key: &str| {
            event
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        let changed = match text(sse::TYPE_FIELD).as_str() {
            "token" => !std::mem::replace(&mut self.record.partial_output, true),
            "thinking" => !std::mem::replace(&mut self.thinking, true),
            "tool_start" => {
                self.open_tools.push((text("call_id"), text("tool")));
                true
            }
            "tool_result" => {
                let call_id = text("call_id");
                self.open_tools.retain(|(id, _)| *id != call_id);
                true
            }
            "tool_permission_request" => {
                let tool = text("tool_name");
                if !self.open_tools.iter().any(|(_, name)| *name == tool) {
                    self.open_tools.push((text("approval_id"), tool));
                }
                self.record.approval_requested = true;
                true
            }
            "llm_retry" => {
                self.record.retries += 1;
                false
            }
            sse::DONE_TYPE => {
                if text(sse::REASON_FIELD) == sse::ABORTED_REASON {
                    self.sidecar_aborted = true;
                } else {
                    self.completed = true;
                }
                false
            }
            sse::ERROR_TYPE => {
                self.outcome = Some(classify_error(event));
                false
            }
            _ => false,
        };
        if changed {
            self.refresh_stage();
            self.write(turn_interrupt::update_running);
        }
    }

    /// 宿主与 sidecar 之间的连接出错（请求没发出去、读流失败、流在终止帧前断开）。
    pub(crate) fn note_network_failure(&mut self, detail: &str) {
        if self.outcome.is_none() {
            self.outcome = Some((REASON_NETWORK, None, clip(detail)));
        }
    }

    /// `host_aborted`：本轮收到过取消信号；`error`：命令以错误返回时的说明。
    pub(crate) fn finish(mut self, host_aborted: bool, error: Option<&str>) {
        let stop = take_stop_reason(&self.stream_id);
        if self.completed {
            self.write(|conn, thread_id, turn_id, _| {
                turn_interrupt::mark_completed(conn, thread_id, turn_id)
            });
            return;
        }
        let (reason, upstream_status, detail) = if host_aborted || self.sidecar_aborted {
            let fallback = if host_aborted {
                REASON_APP_EXIT
            } else {
                REASON_USER_STOP
            };
            (stop.unwrap_or(fallback), None, String::new())
        } else if let Some(outcome) = self.outcome.take() {
            outcome
        } else if let Some(error) = error {
            (REASON_INTERNAL_ERROR, None, clip(error))
        } else {
            (REASON_NETWORK, None, String::new())
        };
        self.refresh_stage();
        self.record.reason = reason.to_string();
        self.record.upstream_status = upstream_status;
        self.record.detail = detail;
        self.record.at_ms = now_ms();
        self.write(turn_interrupt::mark_interrupted);
    }

    fn refresh_stage(&mut self) {
        let mut tools: Vec<String> = Vec::new();
        for (_, name) in &self.open_tools {
            if !name.is_empty() && !tools.contains(name) && tools.len() < TOOLS_MAX {
                tools.push(name.clone());
            }
        }
        self.record.stage = if !self.open_tools.is_empty() {
            STAGE_TOOL
        } else if self.record.partial_output || self.thinking {
            STAGE_GENERATING
        } else {
            ""
        }
        .to_string();
        self.record.tools = tools;
    }

    /// 单语句写入；锁争用时有限次退避重做（非 busy 错误不重试），仍失败只记日志不打断流。
    fn write(
        &self,
        op: impl Fn(&Connection, &str, &str, &InterruptRecord) -> rusqlite::Result<()>,
    ) {
        let Some(conn) = self.conn.as_ref() else {
            return;
        };
        let attempt = || op(conn, &self.thread_id, &self.turn_id, &self.record);
        if let Err(e) = crate::storage::db::busy::retry_on_busy(attempt) {
            tracing::warn!(error = %e, "turn interrupt record write failed");
        }
    }
}

#[cfg(test)]
#[path = "interrupt_tests.rs"]
pub(super) mod tests;
