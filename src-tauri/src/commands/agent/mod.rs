//! Agent / Sidecar 域（`agent_*` / `sidecar_*`）的宿主侧 command 聚合。
//!
//! 历史 `commands/agent.rs` 单文件 1700+ 行，覆盖 SSE 流转发、单飞保护、
//! HITL 审批、模型分配等多个独立子域。
//! P7-4 把它物理拆成域子模块，**对外路径**保持不变：
//!
//! - [`crate::commands::agent::agent_send_message`] / [`crate::commands::agent::agent_abort_stream`]
//! - [`crate::commands::agent::agent_submit_tool_approval`] / [`crate::commands::agent::agent_submit_question_answer`]
//! - [`crate::commands::agent::agent_model_assignments_get`] / [`crate::commands::agent::agent_model_assignments_update`]
//!
//! 共享常量（`agent_codes` / `sidecar_codes` / `sidecar_routes` / `defaults` /
//! `sse`）由 [`constants`] 模块提供并 re-export，保持 `commands::agent::sidecar_routes::*`
//! 等历史路径可用。`SendMessageRequest` 入参 / `StreamAbortSlot` 复用
//! `state::*` 类型不在本模块定义。
//!
//! 子域：
//!
//! - [`constants`]：错误码、sidecar HTTP 路由、默认超时 / 重试、SSE 协议锚点。
//! - [`helpers`]：跨子域共享的 `sidecar_http_client` / `agent_step_err` /
//!   `notify_sidecar_stream_cancel` 等内部工具。
//! - [`credentials`]：发流前的凭据可用性门禁
//!   `ensure_credentials_available`（旧的凭据推送通道已删，见该模块注释）。
//! - [`stream`]：`agent_send_message` SSE 转发、单飞保护、`StreamGuard`。
//! - [`abort`]：`agent_abort_stream` 同步释放 slot 与 sidecar cancel 通知。
//! - [`hitl`]：tool approval / question answer。
//! - [`models`]：sidecar agent model assignments。
//!
//! 命令名 / SSE 协议 / `events::AGENT_STREAM` payload 形状均保持 P7-4 之前
//! 的契约不变。完整契约推演见各子模块顶部注释。

pub(crate) mod abort;
pub(crate) mod activation;
pub(crate) mod constants;
pub(crate) mod credentials;
pub(crate) mod fallback_models_store;
// 轮中送达帧协议（protocol/agent-v1）：宿主透传并记账补写（`stream_midround`），
// headless / 渠道轮由宿主自己落段（`headless_midround`）。
pub(crate) mod generated_midround_delivery;
pub(crate) mod headless;
pub(crate) mod headless_frames;
pub(crate) mod headless_plan;
pub(crate) mod headless_transcript;
pub(crate) mod headless_workers;
pub(crate) mod hitl;
pub(crate) mod interrupt;
pub(crate) mod model_assignments_store;
pub(crate) mod models;
pub(crate) mod request;
pub(crate) mod steer;
pub(crate) mod stream;
pub(crate) mod task_turn;
pub(crate) mod workers;

mod abort_grace;
mod headless_compact;
mod headless_midround;
mod helpers;
mod hitl_install;
mod interrupt_gate;
#[cfg(test)]
mod midround_delivery_contract_tests;
mod plugin_origin;
mod schedule_turn;
pub(crate) mod stop_reason;
mod stream_frames;
mod stream_log;
mod stream_midround;
mod stream_quota;
mod stream_reclaim;
mod stream_release;
mod stream_turn;
mod stream_turn_end;
mod turn_registry;

#[allow(unused_imports)]
pub use constants::{agent_codes, defaults, sidecar_codes, sidecar_routes, sse};
#[allow(unused_imports)]
pub use request::{SendMessageRequest, SkillRuntimeStateRequest};
// 定时运行结算前等执行对话的收尾记录落库（`commands::thread_schedule`）。
pub(crate) use interrupt_gate::wait_turn_record;
