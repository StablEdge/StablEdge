//! peer message 的跨进程契约（经 specta 导出到前端）与常量。

use serde::{Deserialize, Serialize};

/// 消息 id 前缀；模型看到的就是 `pm_<uuid>`。
pub const MESSAGE_ID_PREFIX: &str = "pm_";
/// 单条正文的字符上限。
pub const BODY_MAX_CHARS: usize = 16 * 1024;
/// 一条链最多往返多少跳（`send` 为 0，每次 `reply` 加一）。
pub const HOP_LIMIT: u32 = 16;
/// 每个收件对话在限流窗口内最多收几条。
pub const RATE_LIMIT_PER_TARGET: u32 = 6;
/// 限流窗口。
pub const RATE_WINDOW_MS: i64 = 60_000;
/// 认领租约；须长于前端等用户段落盘的上限（`PEER_WAKE_SAVE_TIMEOUT_MS`，90s）。
pub const CLAIM_LEASE_MS: i64 = 120_000;
/// 来源标题快照的字符上限。
pub const TITLE_MAX_CHARS: usize = 120;
/// `create` 的模型 key 字符上限；与 sidecar `APPROVAL_EDIT_VALUE_MAX_CHARS` 一致。
pub const MODEL_KEY_MAX_CHARS: usize = 200;
/// `create` 的思考强度档位 id 字符上限；与 sidecar `EFFORT_ID_PATTERN` 的长度上限一致。
pub const REASONING_EFFORT_MAX_CHARS: usize = 64;

pub use crate::storage::db::peer_message::STATUS_QUEUED;

pub mod codes {
    pub const THREAD_NOT_FOUND: &str = "PEER_THREAD_NOT_FOUND";
    /// `send` / `get` 的短码按前缀命中多条可见对话；不执行，回执附候选。
    pub const THREAD_ID_AMBIGUOUS: &str = crate::recall::thread_ref::THREAD_ID_AMBIGUOUS;
    pub const SELF_TARGET: &str = "PEER_SELF_TARGET";
    pub const MESSAGE_NOT_FOUND: &str = "PEER_MESSAGE_NOT_FOUND";
    pub const REPLY_NOT_RECIPIENT: &str = "PEER_REPLY_NOT_RECIPIENT";
    pub const ALREADY_REPLIED: &str = "PEER_ALREADY_REPLIED";
    pub const HOP_LIMIT: &str = "PEER_HOP_LIMIT";
    pub const RATE_LIMITED: &str = "PEER_RATE_LIMITED";
    pub const BODY_INVALID: &str = "PEER_BODY_INVALID";
    pub const TITLE_INVALID: &str = "PEER_TITLE_INVALID";
    /// `create` 指定的目标项目在当前账号的项目登记里找不到；回执附候选列表。
    pub const WORKSPACE_NOT_FOUND: &str = "PEER_WORKSPACE_NOT_FOUND";
    /// `create` 按名称找到多个同名项目；回执附同名候选，改传 uuid。
    pub const WORKSPACE_AMBIGUOUS: &str = "PEER_WORKSPACE_AMBIGUOUS";
    /// `create` 的 `model_key` 超长（可用性由 sidecar 校验，宿主只管形状）。
    pub const MODEL_KEY_INVALID: &str = "PEER_MODEL_KEY_INVALID";
    /// `create` 的 `reasoning_effort` 超长（是否属于所选模型由 sidecar 校验）。
    pub const EFFORT_INVALID: &str = "PEER_EFFORT_INVALID";
    pub const STORE_FAILED: &str = "PEER_STORE_FAILED";
}

/// send / reply 的投递方式（请求与回执的 `delivery` 字段）。
pub mod delivery {
    /// 缺省：等收件对话这一轮结束后作为来信轮送达。
    pub const QUEUE: &str = "queue";
    /// 插话：收件对话正在运行时，在它下一次工具 → 思考之间注入当前轮。
    pub const STEER: &str = "steer";
}

/// `delivery="steer"` 回落为排队时回执里的 `steer_fallback` 原因码（信已落库，照常排队送达）。
pub mod steer_fallback {
    /// 收件对话没有正在运行的桌面轮（空闲、headless / 渠道轮、正在停止）。
    pub const NOT_RUNNING: &str = "PEER_STEER_NOT_RUNNING";
    /// 这条信已被别的投递认领（窗口正好在认领排队来信）。
    pub const ALREADY_CLAIMED: &str = "PEER_STEER_ALREADY_CLAIMED";
    /// 运行中的轮没接（刚好收尾、插话已满等）。
    pub const REJECTED: &str = "PEER_STEER_REJECTED";
    /// 投给 sidecar 失败（未就绪、超时）。
    pub const UNAVAILABLE: &str = "PEER_STEER_UNAVAILABLE";
}

/// 项目的对外标识：只给名称与 uuid，不带路径（回给模型的候选列表也用它）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WorkspaceRef {
    pub uuid: String,
    pub name: String,
}

/// 一条 peer 消息的展示视图：前端气泡与 `metadata.peerMessages` 用它。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct PeerMessageView {
    pub id: String,
    pub chain_id: String,
    pub from_thread_id: String,
    /// 发送时的来源标题快照；来源对话还在时前端应按 `from_thread_id` 实时取标题。
    pub from_title: String,
    /// 来源对话所在项目；全局对话为 `None`。
    pub from_workspace_uuid: Option<String>,
    pub to_thread_id: String,
    pub in_reply_to: Option<String>,
    pub hop: u32,
    pub body: String,
    pub created_at_ms: i64,
}

/// 一次认领：`content` 是发给模型的 foot 正文，`messages` 供前端写用户段与气泡。
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
pub struct PeerInboxClaim {
    pub claim_id: String,
    pub thread_id: String,
    pub content: String,
    pub messages: Vec<PeerMessageView>,
    /// 对话自己记住的模型（`thread.meta.model_key`）；认领窗口开跑前用它覆盖窗口内的选择。
    pub thread_model_key: Option<String>,
    /// 对话自己记住的思考强度（`thread.meta.reasoning_effort`）；认领窗口开跑前记进该对话的强度。
    pub thread_reasoning_effort: Option<String>,
}

/// `conversation_created` 事件：Agent 新建了一条对话，前端把它作为标签打开。
///
/// `from_thread_id` 供前端沿用发起对话的模型与模式；`workspace_uuid` 为空表示全局对话。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ConversationCreatedPayload {
    pub thread_id: String,
    pub from_thread_id: String,
    pub workspace_uuid: Option<String>,
    pub title: String,
    /// 新对话记住的模型；`None` 表示没记，前端沿用发起对话的模型。
    pub model_key: Option<String>,
    /// 新对话记住的思考强度（确认卡上选定）；`None` 表示没记，按模型默认 / 用户记忆。
    pub reasoning_effort: Option<String>,
}

/// `peer_inbox_changed` 事件：这条对话有了待投递的消息（或租约释放后又可认领）。
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
pub struct PeerInboxChangedPayload {
    pub thread_id: String,
}
