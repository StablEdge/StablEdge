//! 手机 ↔ 桌面的帧（docs/手机随行配对方案.md §6）。
//!
//! 宿主只认握手与心跳帧；鉴权之后的业务帧（`sync` / `message.send` / `need.resolve` /
//! `turn.stop` …）原样转给前端处理——那边才有桌面对话的真实状态，也才能按桌面当前的模式与
//! 权限去执行。所以这里 `body` 保持为 JSON 值，不在宿主里再定义一遍业务形状。
use serde::{Deserialize, Serialize};

pub const FRAME_VERSION: u32 = 1;
/// 单帧上限：手机发来的最大是一条消息正文，64 KiB 足够。
pub const MAX_INBOUND_FRAME_BYTES: usize = 64 * 1024;
/// 发给手机的单帧上限。前端按字节预算裁过（约 50 KiB），这里是兜底：超了就不发并记日志，
/// 免得手机端 WebSocket 因单帧过大直接断开连接。
pub const MAX_OUTBOUND_FRAME_BYTES: usize = 64 * 1024;
/// 回执超过单帧上限时改回的失败码（见 [`Frame::too_large_ack`]）。
pub const ACK_FRAME_TOO_LARGE: &str = "frame_too_large";

pub mod types {
    pub const PAIR_HELLO: &str = "pair.hello";
    pub const PAIR_PENDING: &str = "pair.pending";
    pub const PAIR_ACCEPTED: &str = "pair.accepted";
    pub const PAIR_REJECTED: &str = "pair.rejected";
    pub const AUTH_HELLO: &str = "auth.hello";
    pub const AUTH_CHALLENGE: &str = "auth.challenge";
    pub const AUTH_RESPONSE: &str = "auth.response";
    pub const AUTH_OK: &str = "auth.ok";
    pub const AUTH_FAILED: &str = "auth.failed";
    pub const PING: &str = "ping";
    pub const PONG: &str = "pong";
    pub const ACK: &str = "ack";
    pub const SESSION_REVOKED: &str = "session.revoked";
    pub const DEVICE_UPDATED: &str = "device.updated";
    /// 安全档（docs/mode/手机安全档契约.md §3）：四个上行帧全由宿主处理，不转前端；
    /// `changed` 是宿主推给所有在线手机的下行帧。
    pub const THREAD_SAFETY_CHALLENGE: &str = "thread.safety.challenge";
    pub const THREAD_SAFETY_SET: &str = "thread.safety.set";
    pub const THREAD_SAFETY_GET: &str = "thread.safety.get";
    pub const THREAD_SAFETY_GLOBAL_SET: &str = "thread.safety.global_set";
    pub const THREAD_SAFETY_CHANGED: &str = "thread.safety.changed";
    /// 手机点亮 / 熄灭插件（业务帧）；安全档第 2 层拦截在转前端之前看它（§7.8.2）。
    pub const PLUGIN_TOGGLE: &str = "plugin.toggle";
    /// 密钥类卡片在手机上填写（§6.22）：`submit` 是上行帧，只在宿主处理、不转前端；
    /// `form` / `form.closed` 是宿主只推给声明了 `secret_input` 能力的会话的下行帧。
    pub const SECRET_SUBMIT: &str = "secret.submit";
    pub const SECRET_FORM: &str = "secret.form";
    pub const SECRET_FORM_CLOSED: &str = "secret.form.closed";
    /// 同事卡（转发 / 派待办）在手机上确认（同事三线接口 §6）：`submit` 上行、只在宿主核对；
    /// `form` / `form.closed` 只推给声明了 `colleague_confirm` 能力的会话。
    pub const COLLEAGUE_SUBMIT: &str = "colleague.submit";
    pub const COLLEAGUE_FORM: &str = "colleague.form";
    pub const COLLEAGUE_FORM_CLOSED: &str = "colleague.form.closed";
    /// 收件箱（系统通知方案 D9，§6.23）：五个上行业务帧（含接入 / 拒绝待办）两种模式都在宿主处理、不转前端；
    /// `inbox.changed` 是宿主推给手机的计数。
    pub const TODO_LIST: &str = "todo.list";
    pub const CHANNEL_PEER_LIST: &str = "channel_peer.list";
    pub const CHANNEL_PEER_RESOLVE: &str = "channel_peer.resolve";
    pub const TODO_ACCEPT: &str = "todo.accept";
    pub const TODO_REJECT: &str = "todo.reject";
    pub const INBOX_CHANGED: &str = "inbox.changed";
    /// 手机终端（§6.24）：五个上行帧两种模式都在宿主处理（`business/terminal.rs`）；
    /// `terminal.output` 是宿主只推给订阅它的那条连接的下行帧。
    pub const TERMINAL_READ: &str = "terminal.read";
    pub const TERMINAL_WATCH: &str = "terminal.watch";
    pub const TERMINAL_UNWATCH: &str = "terminal.unwatch";
    pub const TERMINAL_WRITE: &str = "terminal.write";
    pub const TERMINAL_KILL: &str = "terminal.kill";
    pub const TERMINAL_OUTPUT: &str = "terminal.output";
    /// 手机新建待办（§6.25）：表单选项与新建，宿主处理（`business/todo_create.rs`）。
    pub const TODO_FORM: &str = "todo.form";
    pub const TODO_CREATE: &str = "todo.create";
    /// 中转会合信息变了，宿主主动下发新的 `{url, rv_id, ticket}`（以前只在 `pair.accepted.relay` 里带）。
    pub const RELAY_TICKET: &str = "relay.ticket";
    /// 对话明细分批加载（§6.26）：目录与正文两个上行帧两种模式都在宿主处理（`business/turn_pages.rs`）；
    /// `conversation.turn` 是只推给分页打开着这条对话的设备的下行帧。
    pub const CONVERSATION_OUTLINE: &str = "conversation.outline";
    pub const CONVERSATION_TURNS: &str = "conversation.turns";
    pub const CONVERSATION_TURN: &str = "conversation.turn";
    pub const CONVERSATION_APPEND: &str = "conversation.append";
}

/// `auth.hello` / `pair.hello` 的 `caps` 里手机可以声明的能力；不认识的项忽略。`inbox` 记进账本，见 `inbox_caps`。
pub const CAP_SECRET_INPUT: &str = "secret_input";
pub const CAP_COLLEAGUE_CONFIRM: &str = "colleague_confirm";
pub const CAP_INBOX: &str = "inbox";

/// 本次会话里手机声明的能力（只认握手第一帧，重连以新的为准）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Caps {
    pub secret_input: bool,
    pub colleague_confirm: bool,
    pub inbox: bool,
}

impl Caps {
    pub fn of(hello: &Frame) -> Self {
        let listed = |cap: &str| {
            hello
                .body
                .get("caps")
                .and_then(serde_json::Value::as_array)
                .is_some_and(|caps| caps.iter().any(|item| item.as_str() == Some(cap)))
        };
        Self {
            secret_input: FEATURES.secret_input && listed(CAP_SECRET_INPUT),
            colleague_confirm: FEATURES.colleague_confirm && listed(CAP_COLLEAGUE_CONFIRM),
            inbox: FEATURES.inbox && listed(CAP_INBOX),
        }
    }
}

/// 手机可以发的业务帧；不在表里的一律回 `unsupported`，不转给前端。
pub const BUSINESS_TYPES: &[&str] = &[
    "sync",
    "conversation.open",
    "message.send",
    "need.resolve",
    "turn.stop",
    "models.list",
    "message.edit",
    "conversation.fork",
    "capabilities.list",
    types::PLUGIN_TOGGLE,
    "message.thinking",
    "conversation.close",
    "conversation.pin",
    "project.pin",
    "conversation.move",
    "folder.pin",
    "folder.create",
    "folder.rename",
    "folder.delete",
    "project.rename",
    "project.delete",
    "project.convert_candidates",
    "project.convert_coordination",
    "conversation.rename",
    "conversation.delete",
    "conversation.fork_worktree",
    "attachment.preview",
    "artifact.list",
    "conversation.resume",
    "conversation.abandon",
    "card_timeout.set",
    "kb.entries",
    "kb.list",
    "kb.textkb",
    "kb.docs",
    "kb.doc",
    "kb.search",
    "kb.find",
    "kb.upload",
    "kb.folder.create",
    "kb.rename",
    "kb.delete",
    "kb.doc.save",
    "kb.doc.create",
    "kb.textkb.create",
    "queue.insert",
    "queue.edit",
    "queue.remove",
    types::TODO_LIST,
    types::CHANNEL_PEER_LIST,
    types::CHANNEL_PEER_RESOLVE,
    types::TODO_ACCEPT,
    types::TODO_REJECT,
    types::TERMINAL_READ,
    types::TERMINAL_WATCH,
    types::TERMINAL_UNWATCH,
    types::TERMINAL_WRITE,
    types::TERMINAL_KILL,
    types::TODO_FORM,
    types::TODO_CREATE,
    types::CONVERSATION_OUTLINE,
    types::CONVERSATION_TURNS,
];

/// `auth.ok` 里的 `features`（见 protocol_features.rs）。
pub use super::protocol_features::{Features, FEATURES};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    #[serde(default = "default_version")]
    pub v: u32,
    #[serde(default)]
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub ts: i64,
    #[serde(default)]
    pub body: serde_json::Value,
}

fn default_version() -> u32 {
    FRAME_VERSION
}

impl Frame {
    pub fn new(kind: &str, body: serde_json::Value) -> Self {
        Self {
            v: FRAME_VERSION,
            id: uuid::Uuid::new_v4().to_string(),
            kind: kind.to_owned(),
            ts: chrono::Utc::now().timestamp_millis(),
            body,
        }
    }

    pub fn ack_ok(re: &str, body: serde_json::Value) -> Self {
        let mut payload = serde_json::json!({ "ok": true });
        if let (Some(target), Some(extra)) = (payload.as_object_mut(), body.as_object()) {
            for (key, value) in extra {
                target.insert(key.clone(), value.clone());
            }
        }
        let mut frame = Self::new(types::ACK, payload);
        frame.with_re(re);
        frame
    }

    pub fn ack_err(re: &str, code: &str, message: &str) -> Self {
        let mut frame = Self::new(
            types::ACK,
            serde_json::json!({ "ok": false, "code": code, "message": message }),
        );
        frame.with_re(re);
        frame
    }

    /// 失败回执带附加字段（如 `forbidden` 的 `reason`）；`ok` / `code` / `message` / `re` 不许覆盖。
    pub fn ack_err_with(re: &str, code: &str, message: &str, extra: &serde_json::Value) -> Self {
        let mut frame = Self::ack_err(re, code, message);
        if let (Some(target), Some(extra)) = (frame.body.as_object_mut(), extra.as_object()) {
            for (key, value) in extra {
                if !matches!(key.as_str(), "ok" | "code" | "message" | "re") {
                    target.insert(key.clone(), value.clone());
                }
            }
        }
        frame
    }

    /// 超过 [`MAX_OUTBOUND_FRAME_BYTES`] 的回执换成同一 `re` 的 `frame_too_large` 失败回执，手机立即知道、不干等到
    /// 超时；不是回执、没有 `re`，或本身已是这种回执时为 `None`（调用方照常丢弃）。
    pub fn too_large_ack(&self) -> Option<Self> {
        let code = self.body.get("code").and_then(serde_json::Value::as_str);
        if self.kind != types::ACK || code == Some(ACK_FRAME_TOO_LARGE) {
            return None;
        }
        let re = self.body.get("re")?.as_str()?;
        Some(Self::ack_err(
            re,
            ACK_FRAME_TOO_LARGE,
            "reply exceeds the frame size limit",
        ))
    }

    fn with_re(&mut self, re: &str) {
        if let Some(map) = self.body.as_object_mut() {
            // `re` 放在帧顶层更直观，但手机端解码帧时只需一个 body 结构，放 body 里少一层特例。
            map.insert("re".into(), serde_json::Value::String(re.to_owned()));
        }
    }

    pub fn encode(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    pub fn decode(text: &str) -> Option<Self> {
        if text.len() > MAX_INBOUND_FRAME_BYTES {
            return None;
        }
        serde_json::from_str(text).ok()
    }

    pub fn str_field(&self, key: &str) -> Option<&str> {
        self.body
            .get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.is_empty())
    }
}

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;
