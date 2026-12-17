//! Agent 跨对话通信（peer message）。
//!
//! 主对话的 Agent 用 `conversation(action="send"|"reply")` 给另一条对话发消息；Host 落库、
//! 校验、限流，再由负责该对话的窗口认领投递（[`inbox`]），收件对话不用打开。设计见
//! `docs/mode/Agent跨对话通信方案.md`。
//!
//! 分层：
//! * `crate::storage::db::peer_message`：`peer_message` 表的读写，不含业务判断；
//! * [`create`]：`conversation(action="create")` 新建普通对话并投递首信；
//! * [`target`]：`create` 的目标项目解析（沿用 / 指定项目 / 全局）；
//! * [`service`]：send / reply 的校验与限流，claim / settle 的租约；
//! * [`thread_target`]：`send` 目标对话的短码解析（前缀匹配见 `recall::thread_ref`）；
//! * [`format`]：把消息拼成给模型的 foot 正文（转义伪造标签）；
//! * [`inbox`]：认领窗口归属判定与事件广播；
//! * [`steer`]：`delivery="steer"` 把单条信插进收件对话正在运行的轮，按认领 id 结算；
//! * [`receipt`]：网关回执 JSON。

pub mod create;
pub mod format;
pub mod inbox;
pub mod receipt;
pub mod service;
pub mod steer;
pub mod target;
pub mod thread_target;
pub mod types;

/// 只给 codegen 登记类型用。
#[cfg(feature = "codegen")]
pub use types::PeerInboxChangedPayload;
pub use types::PeerInboxClaim;
