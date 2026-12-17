//! 收尾：取消一轮（`session/cancel`、`$/cancel_request`）、关会话（`session/close`）、收回挂在 IDE 那边的
//! 反向请求、宿主断开、IDE 关了 stdin。

use std::io::Write;

use serde_json::{json, Value};

use super::agent::Agent;
use super::methods;
use super::prompt;
use super::schema::{CancelRequest, PromptResponse, StopReason};
use super::session::Turn;
use super::translate;
use super::turns::Pending;
use crate::i18n::t;
use crate::protocol::methods as bridge;

const STREAM_ID_FIELD: &str = "stream_id";

impl<W: Write> Agent<W> {
    fn abort(&mut self, stream_id: &str) {
        let params = json!({ STREAM_ID_FIELD: stream_id });
        let _ = self.conn.client.send(bridge::TURN_ABORT, params);
    }

    /// 取走这个会话（`None` 为全部）挂在 IDE 那边的反向请求，并发 `$/cancel_request` 收回。
    pub(super) fn take_pending(&mut self, session_id: Option<&str>) -> Vec<Pending> {
        let ids: Vec<u64> = self
            .pending
            .iter()
            .filter(|(_, pending)| session_id.is_none_or(|id| pending.session_id() == id))
            .map(|(id, _)| *id)
            .collect();
        let mut taken = Vec::new();
        for id in ids {
            taken.extend(self.pending.remove(&id));
            let params = CancelRequest {
                request_id: json!(id),
            };
            self.out.notify(methods::CANCEL_REQUEST, params);
        }
        taken
    }

    /// `session/cancel`：中止这一轮，挂着的卡按拒绝 / 没答交给宿主；prompt 等 `turn_end` 回 `cancelled`
    /// （规范不许回错误）。
    pub(super) fn cancel(&mut self, session_id: &str) {
        let Some(turn) = self.turn_mut(session_id) else {
            return;
        };
        if turn.cancelled {
            return;
        }
        turn.cancelled = true;
        let stream_id = turn.stream_id.clone();
        self.abort(&stream_id);
        for pending in self.take_pending(Some(session_id)) {
            match pending {
                Pending::Permission { frame, .. } => self.approve(&frame, None),
                Pending::Question { frame, .. } => self.answer(&frame, None),
            }
        }
    }

    /// `$/cancel_request`：对在等的 `session/prompt` 等同 `session/cancel`。别的请求都是当场答完的，
    /// 收到时早已回过，忽略。
    pub(super) fn cancel_request(&mut self, request_id: &Value) {
        let session_id = self
            .sessions
            .iter()
            .find(|(_, session)| {
                let turn = session.turn.as_ref();
                turn.is_some_and(|turn| turn.request_id == *request_id)
            })
            .map(|(id, _)| id.clone());
        if let Some(session_id) = session_id {
            self.cancel(&session_id);
        }
    }

    /// `session/close`：有在跑的一轮就中止，prompt 当场回 `cancelled`（不再等 `turn_end`）；
    /// 不认识的会话也算成功（规范要求幂等）。
    pub(super) fn close(&mut self, session_id: &str) {
        self.cancel(session_id);
        let Some(session) = self.sessions.remove(session_id) else {
            return;
        };
        if let Some(turn) = session.turn {
            self.streams.remove(&turn.stream_id);
            prompt::discard(turn.scratch.as_deref());
            let response = PromptResponse {
                stop_reason: StopReason::Cancelled,
            };
            self.out.result(&turn.request_id, response);
        }
    }

    /// 宿主断开：在等的 prompt 全回 -32603（`data.code` 是 `APP_SERVER_HOST_LOST`），挂着的反向请求收回。
    pub(super) fn host_lost(&mut self) {
        eprintln!("[acp] {}", t("tui:exec.hostLost"));
        self.take_pending(None);
        self.streams.clear();
        let turns: Vec<Turn> = self
            .sessions
            .values_mut()
            .filter_map(|session| session.turn.take())
            .collect();
        let error = translate::host_lost();
        for turn in turns {
            prompt::discard(turn.scratch.as_deref());
            self.out.error(&turn.request_id, &error);
        }
    }

    /// IDE 关了 stdin：中止还在跑的轮次（随后关连接，宿主也会按连接收尾）。
    pub(super) fn shutdown(&mut self) {
        let streams: Vec<String> = self.streams.keys().cloned().collect();
        for stream_id in streams {
            self.abort(&stream_id);
        }
    }
}
