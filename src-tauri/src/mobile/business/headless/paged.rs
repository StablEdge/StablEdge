//! 宿主投影下的分批加载（§6.26）：`conversation.open {paged: true}` 的设备不收整窗消息，改收
//! `conversation.turn`（在跑那一轮整轮替换）；增量 `conversation.append` 照收。
//!
//! 窗口投影（缺省）由前端做同样的事；这里是纯终端宿主与「宿主投影」偏好下的同一套规则。
use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::super::super::protocol::types;
use super::super::turn_pages::TURNS_BYTE_BUDGET;
use super::super::view::turn_window::{outline_item, turn_value, OutlineSource, TurnHead};
use super::super::view::{BridgeInput, Frame, Outgoing, Texts, ThreadInput};
use crate::commands::storage::thread_user_source::classify;

const MESSAGES: &str = "conversation.messages";
const USER: &str = "user";

/// 分页打开着的 (设备, 对话)，以及每条对话上次推出的最后一轮。
#[derive(Debug, Default)]
pub(super) struct Paged {
    pairs: HashSet<(String, String)>,
    sent: HashMap<String, (String, String)>,
}

impl Paged {
    /// 重复打开幂等；首次打开时忘掉上次推过的，下一拍补推一次最后一轮。
    pub(super) fn open(&mut self, device: &str, conversation: &str) {
        if self
            .pairs
            .insert((device.to_owned(), conversation.to_owned()))
        {
            self.sent.remove(conversation);
        }
    }

    /// 关掉这台设备的这条对话（不带对话 id 时关掉这台设备的全部）。
    pub(super) fn close(&mut self, device: &str, conversation: Option<&str>) {
        self.pairs
            .retain(|(d, c)| d != device || conversation.is_some_and(|id| id != c));
    }

    fn is_paged(&self, device: &str, conversation: &str) -> bool {
        self.pairs
            .iter()
            .any(|(d, c)| d == device && c == conversation)
    }

    /// 整窗消息（投影已只发给在看的设备，`view/bridge_viewers.rs`）不发给分页打开着这条对话的设备；其余帧原样。
    pub(super) fn route(&self, mut out: Vec<Outgoing>) -> Vec<Outgoing> {
        out.retain(|item| {
            let whole = item.frame.kind == MESSAGES;
            let device = item.device.as_deref();
            !whole || device.is_none_or(|d| !self.is_paged(d, conversation_of(&item.frame)))
        });
        out
    }

    /// 分页打开着的对话，最后一轮变了（新消息、状态、跑完）就推 `conversation.turn`；新的一轮带目录一条。
    pub(super) fn turns(&mut self, input: &BridgeInput) -> Vec<Outgoing> {
        let online: HashSet<&String> = input.online.iter().collect();
        let texts = Texts::for_locale(input.locale.as_deref().unwrap_or_default());
        let root = input.workspace_root.as_deref();
        let mut out = Vec::new();
        let conversations: HashSet<&String> = self.pairs.iter().map(|(_, c)| c).collect();
        let mut sent = Vec::new();
        for conversation in conversations {
            let Some(thread) = input.threads.iter().find(|t| &t.meta.id == conversation) else {
                continue;
            };
            let Some((turn_id, frame)) = last_turn(thread, input, (texts, root)) else {
                continue;
            };
            let text = frame.to_string();
            let before = self.sent.get(conversation.as_str());
            if before.is_some_and(|(_, last)| *last == text) {
                continue;
            }
            let mut body = json!({"cursor": 0, "conversation_id": conversation, "turn": frame});
            if before.is_some_and(|(id, _)| *id != turn_id) {
                body["outline_item"] = outline_of(thread, input);
            }
            for (device, _) in self
                .pairs
                .iter()
                .filter(|(d, c)| c == conversation && online.contains(d))
            {
                out.push(Outgoing {
                    device: Some(device.clone()),
                    frame: Frame {
                        kind: types::CONVERSATION_TURN.to_owned(),
                        body: body.clone(),
                    },
                });
            }
            sent.push((conversation.clone(), (turn_id, text)));
        }
        self.sent.extend(sent);
        out
    }
}

fn conversation_of(frame: &Frame) -> &str {
    frame
        .body
        .get("conversation_id")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn is_user(segment: &Value) -> bool {
    [segment.get("segType"), segment.get("role")]
        .into_iter()
        .any(|value| value.and_then(Value::as_str) == Some(USER))
}

fn str_at<'a>(segment: &'a Value, key: &str) -> &'a str {
    segment.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 最后一轮的起点：同一 `turnId` 连着的几个用户段算一轮，取第一段（同 bridgeTurns.ts）。
fn last_start(thread: &ThreadInput) -> Option<usize> {
    let segments = &thread.segments;
    let mut start = segments.iter().rposition(is_user)?;
    while start > 0
        && is_user(&segments[start - 1])
        && str_at(&segments[start - 1], "turnId") == str_at(&segments[start], "turnId")
    {
        start -= 1;
    }
    Some(start)
}

/// 最后一轮（读到的尾部里最后一个用户段起）：(`turn_id`, `Turn` JSON)。
fn last_turn(
    thread: &ThreadInput,
    input: &BridgeInput,
    env: (Texts, Option<&str>),
) -> Option<(String, Value)> {
    let start = last_start(thread)?;
    let user = &thread.segments[start];
    let mut turn = thread.clone();
    turn.segments = thread.segments[start..].to_vec();
    let head = TurnHead {
        id: str_at(user, "turnId").to_owned(),
        seq: user.get("seqNo").and_then(Value::as_i64).unwrap_or(-1),
        at: user.get("createdAt").and_then(Value::as_i64).unwrap_or(0),
        running: thread.streaming,
    };
    let id = head.id.clone();
    let value = turn_value(&turn, head, env, &input.attachment_sizes, TURNS_BYTE_BUDGET);
    Some((id, value))
}

fn outline_of(thread: &ThreadInput, input: &BridgeInput) -> Value {
    let Some(user) = last_start(thread).map(|start| &thread.segments[start]) else {
        return Value::Null;
    };
    let origin = classify(user);
    let source = OutlineSource {
        id: str_at(user, "turnId"),
        seq: user.get("seqNo").and_then(Value::as_i64).unwrap_or(-1),
        at: user.get("createdAt").and_then(Value::as_i64).unwrap_or(0),
        content: str_at(user, "content"),
        source: &origin.source,
        peer_title: origin.peer_from_title.as_deref(),
        worker_name: origin.worker_name.as_deref(),
        worker_title: origin.worker_title.as_deref(),
        model_key: None,
    };
    serde_json::to_value(outline_item(&source, &input.attachment_sizes)).unwrap_or(Value::Null)
}

#[cfg(test)]
#[path = "paged_tests.rs"]
mod tests;
