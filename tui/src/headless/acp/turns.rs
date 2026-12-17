//! 一轮的收发：`session/prompt` → `turn.send`，宿主帧 → `session/update`，审批卡 / 提问卡 → 反向请求，
//! `turn_end` → 回 prompt。取消和收尾在 [`super::cancel`]。
//!
//! 审批卡、提问卡在 IDE 那边挂着时这一轮结束了（宿主超时、别处答了、取消）：给 IDE 发
//! `$/cancel_request` 收回那条反向请求，之后到的应答按 id 对不上，丢掉。

use std::collections::HashSet;
use std::io::Write;

use serde_json::{json, Value};

use super::agent::{parse, Agent, Handled};
use super::methods;
use super::prompt::{self, Prompt};
use super::rpc::{errors, RpcError};
use super::schema::{
    ElicitationResponse, PermissionOutcome, PermissionResponse, PromptRequest, PromptResponse,
};
use super::session::{Session, Turn};
use super::translate::{self, setup_error, turn_error};
use crate::headless::client::CallError;
use crate::headless::codes::BAD_REPLY_CODE;
use crate::headless::stream::TurnEvent;
use crate::headless::turn::{TurnResult, Update};
use crate::i18n::t;
use crate::protocol::{codes, host_info, methods as bridge};

/// `turn.send` / `turn.abort` / `turn.answer` 的参数和应答字段。
mod fields {
    pub const THREAD_ID: &str = "thread_id";
    pub const TEXT: &str = "text";
    pub const MODE: &str = "mode";
    pub const MODEL: &str = "model";
    pub const EFFORT: &str = "effort";
    pub const ATTACHMENTS: &str = "attachments";
    pub const STREAM_ID: &str = "stream_id";
    pub const QUESTION_ID: &str = "question_id";
    pub const QUESTIONS: &str = "questions";
    pub const QUESTION: &str = "question";
    pub const ANSWERS: &str = "answers";
}
const QUESTION_SEPARATOR: &str = "\n";

/// 等 IDE 回的反向请求（带着原卡，回来时翻成 `turn.approve` / `turn.answer`）。
#[derive(Debug)]
pub(super) enum Pending {
    Permission { session_id: String, frame: Value },
    Question { session_id: String, frame: Value },
}

impl Pending {
    pub(super) fn session_id(&self) -> &str {
        match self {
            Self::Permission { session_id, .. } | Self::Question { session_id, .. } => session_id,
        }
    }
}

/// `turn.send` 的参数：模式、模型、强度取会话记下的（没记过不给，宿主按对话记住的）。
fn send_params(session_id: &str, session: &Session, prompt: &Prompt) -> Value {
    let mut params = json!({
        fields::THREAD_ID: session_id,
        fields::TEXT: prompt.text,
        fields::MODE: session.mode,
    });
    if let Some(model) = &session.model {
        params[fields::MODEL] = json!(model);
    }
    if let Some(effort) = &session.effort {
        params[fields::EFFORT] = json!(effort);
    }
    if !prompt.attachments.is_empty() {
        params[fields::ATTACHMENTS] = json!(prompt.attachments);
    }
    params
}

fn questions_of(frame: &Value) -> Vec<Value> {
    frame[fields::QUESTIONS]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

impl<W: Write> Agent<W> {
    /// 发出去就登记，等 `turn_end` 再回（`Ok(None)`）。
    pub(super) fn prompt(&mut self, id: &Value, params: Value) -> Handled {
        let request: PromptRequest = parse(params)?;
        let session_id = request.session_id;
        let session = self
            .sessions
            .get(&session_id)
            .ok_or_else(|| RpcError::session_not_found(&session_id))?;
        if session.turn.is_some() {
            let busy = RpcError::new(errors::INTERNAL, t("tui:acp.busy"));
            return Err(busy.with_code(codes::TURN_BUSY));
        }
        let built = prompt::build(&request.prompt, &mut self.scratch)?;
        let params = send_params(&session_id, session, &built);
        let reply = self.conn.call(bridge::TURN_SEND, params, None);
        let stream_id = match reply {
            Ok(reply) => reply[fields::STREAM_ID]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            Err(error) => {
                prompt::discard(built.dir.as_deref());
                return Err(match error {
                    CallError::Remote(remote) => turn_error(&remote.code, &remote.to_string()),
                    other => setup_error(&other),
                });
            }
        };
        if stream_id.is_empty() {
            prompt::discard(built.dir.as_deref());
            let error = RpcError::new(errors::INTERNAL, bridge::TURN_SEND);
            return Err(error.with_code(BAD_REPLY_CODE));
        }
        let Some(session) = self.sessions.get_mut(&session_id) else {
            prompt::discard(built.dir.as_deref());
            return Err(RpcError::session_not_found(&session_id));
        };
        session.turn = Some(Turn {
            request_id: id.clone(),
            stream_id: stream_id.clone(),
            result: TurnResult::default(),
            announced: HashSet::new(),
            cancelled: false,
            scratch: built.dir,
        });
        self.streams.insert(stream_id, session_id);
        Ok(None)
    }

    /// 宿主的推送：登录态变了，或某一轮的帧 / 结束。认不出的 `stream_id`（别的连接起的轮次）不管。
    pub(super) fn on_host_event(&mut self, name: &str, data: &Value) {
        if self.on_auth_event(name, data) {
            return;
        }
        let Some((stream_id, event)) = TurnEvent::parse(name, data) else {
            return;
        };
        let Some(session_id) = self.streams.get(&stream_id).cloned() else {
            return;
        };
        match event {
            TurnEvent::Frame(frame) => self.on_frame(&session_id, &frame),
            TurnEvent::End(end) => self.on_end(&session_id, &stream_id, &end),
        }
    }

    pub(super) fn turn_mut(&mut self, session_id: &str) -> Option<&mut Turn> {
        self.sessions.get_mut(session_id)?.turn.as_mut()
    }

    fn on_frame(&mut self, session_id: &str, frame: &Value) {
        let Some(turn) = self.turn_mut(session_id) else {
            return;
        };
        let cancelled = turn.cancelled;
        let updates = turn.result.apply(frame);
        for update in updates {
            match update {
                Update::Permission(card) => self.permission(session_id, card, cancelled),
                Update::Question(card) => self.question(session_id, card, cancelled),
                other => {
                    let Some(turn) = self.turn_mut(session_id) else {
                        return;
                    };
                    if let Some(update) = translate::session_update(&other, &mut turn.announced) {
                        self.notify(session_id, update);
                    }
                }
            }
        }
    }

    /// 审批卡：取消了就直接拒，否则问 IDE。
    fn permission(&mut self, session_id: &str, card: Value, cancelled: bool) {
        if cancelled {
            self.approve(&card, None);
            return;
        }
        let request = translate::permission_request(session_id, &card);
        let id = self.out.request(methods::REQUEST_PERMISSION, request);
        let session_id = session_id.to_owned();
        self.pending.insert(
            id,
            Pending::Permission {
                session_id,
                frame: card,
            },
        );
    }

    /// 提问卡：IDE 声明了表单就走 `elicitation/create`（凭据等终端答不了的题不进表单）；没声明、
    /// 或一道能进表单的都没有，就当场回「没答」，并发一段说明。
    fn question(&mut self, session_id: &str, card: Value, cancelled: bool) {
        let questions = questions_of(&card);
        let form = (!cancelled && self.caps.elicitation_form())
            .then(|| translate::elicitation(session_id, &questions))
            .flatten();
        let Some(form) = form else {
            self.answer(&card, None);
            if !cancelled {
                let asked: Vec<&str> = questions
                    .iter()
                    .filter_map(|question| question[fields::QUESTION].as_str())
                    .collect();
                let question = asked.join(QUESTION_SEPARATOR);
                self.say(
                    session_id,
                    t!("tui:acp.questionUnsupported", question = question),
                );
            }
            return;
        };
        let id = self.out.request(methods::ELICITATION_CREATE, form);
        let session_id = session_id.to_owned();
        self.pending.insert(
            id,
            Pending::Question {
                session_id,
                frame: card,
            },
        );
    }

    pub(super) fn approve(&mut self, card: &Value, option_id: Option<&str>) {
        let params = translate::approve_params(card, option_id);
        let _ = self.conn.client.send(bridge::TURN_APPROVE, params);
    }

    pub(super) fn answer(&mut self, card: &Value, response: Option<&ElicitationResponse>) {
        let unsupported = self
            .conn
            .has_capability(host_info::QUESTION_UNSUPPORTED_MARKER);
        let answers = translate::answers(&questions_of(card), response, unsupported);
        let params = json!({
            fields::QUESTION_ID: card[fields::QUESTION_ID],
            fields::ANSWERS: answers,
        });
        let _ = self.conn.client.send(bridge::TURN_ANSWER, params);
    }

    /// IDE 回了反向请求（出错、对不上格式都按拒绝 / 没答）。
    pub(super) fn on_response(&mut self, id: &Value, result: Result<Value, Value>) {
        let Some(pending) = id.as_u64().and_then(|id| self.pending.remove(&id)) else {
            return;
        };
        let result = result.ok();
        match pending {
            Pending::Permission { frame, .. } => {
                let picked = result.and_then(|value| parse::<PermissionResponse>(value).ok());
                let option = match picked.map(|response| response.outcome) {
                    Some(PermissionOutcome::Selected { option_id }) => Some(option_id),
                    Some(PermissionOutcome::Cancelled) | None => None,
                };
                self.approve(&frame, option.as_deref());
            }
            Pending::Question { frame, .. } => {
                let response = result.and_then(|value| parse::<ElicitationResponse>(value).ok());
                self.answer(&frame, response.as_ref());
            }
        }
    }

    fn on_end(&mut self, session_id: &str, stream_id: &str, end: &Value) {
        self.streams.remove(stream_id);
        let Some(mut turn) = self
            .sessions
            .get_mut(session_id)
            .and_then(|s| s.turn.take())
        else {
            return;
        };
        turn.result.finish(end);
        prompt::discard(turn.scratch.as_deref());
        self.take_pending(Some(session_id));
        match translate::finish(&turn.result, turn.cancelled) {
            Ok(stop_reason) => self
                .out
                .result(&turn.request_id, PromptResponse { stop_reason }),
            Err(error) => self.out.error(&turn.request_id, &error),
        }
    }
}
