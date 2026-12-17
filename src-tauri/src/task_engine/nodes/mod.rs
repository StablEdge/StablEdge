//! 宿主原生节点执行器（1a）：与图形版 `flow/nodes/runners`、`task/runners` 逐条对齐。
//!
//! - [`basic`]：start、end、text_input、delay、template、variable_aggregator、condition；
//! - [`container`]：iteration、loop（经 `NodeCall::run_subflow` 跑子图）；
//! - [`media`]：image_gen、video_gen（后端没接入，同图形版直接失败）；
//! - [`human_review`]：登记待审项等作答（[`crate::task_engine::review`]）。
//!
//! 执行节点（1b，经 [`super::registry`] 的挂接点登记）：
//!
//! - [`code`]：宿主 `security::code_run`（Python / 随包 node）；
//! - [`script`]：`commands::task_exec_core`（与图形版 `task_node_exec_script` 同一本体）；
//! - [`http`]：`commands::flow_http_core`（与图形版 `flow_http_request` 同一本体）；
//! - [`remote`]：远端控制的主动投递（同图形版 `channel_send_text`）；
//! - [`notify`]：提醒事件 `AttentionKind::TaskNotify`（系统通知与手机推送订阅它）；
//! - [`agent`]：一轮无人值守隐藏对话（`commands::agent::task_turn`，与会话同一条 `agent_send_message`）；
//! - [`llm`]：DAB 流式对话（`task_engine::llm_stream`），输入拼装在 `llm_input`。

pub(super) mod agent;
mod basic;
pub(super) mod code;
mod container;
pub(super) mod http;
mod human_review;
pub(super) mod llm;
mod llm_input;
mod media;
pub(super) mod notify;
pub(super) mod remote;
pub(super) mod script;

use serde_json::Value;

use super::codes::{TASK_ENGINE_NODE_FAILED, TASK_ENGINE_NODE_UNSUPPORTED};
use super::registry::{ExecFn, NodeCall, NodeError, Outputs};
use super::text::{keys, params, RunText};
use crate::state::AppState;

/// 原生节点表（节点类型 → 执行函数）；类型名与 `TaskNode::node_type` 同值。
pub(crate) const NATIVE: &[(&str, ExecFn)] = &[
    ("start", basic::start),
    ("end", basic::end),
    ("text_input", basic::text_input),
    ("delay", basic::delay),
    ("template", basic::template),
    ("variable_aggregator", basic::variable_aggregator),
    ("condition", basic::condition),
    ("iteration", container::iteration),
    ("loop", container::run_loop),
    ("image_gen", media::media),
    ("video_gen", media::media),
    ("human_review", human_review::human_review),
];

/// 执行器拿到的节点和登记的类型对不上（注册表写错才会出现）。
fn mismatch(call: &NodeCall<'_>) -> NodeError {
    NodeError::Failed(
        RunText::new(keys::NODE_UNSUPPORTED)
            .with(params::NODE_TYPE, call.node.node_type())
            .code(TASK_ENGINE_NODE_UNSUPPORTED),
    )
}

/// 执行节点用的宿主状态；还没就绪时节点失败（不 panic）。
fn host_state() -> Result<&'static AppState, NodeError> {
    crate::host::try_app_state().ok_or_else(|| {
        NodeError::Failed(RunText::new(keys::HOST_NOT_READY).code(TASK_ENGINE_NODE_FAILED))
    })
}

/// 宿主能力返回的错误 → 节点失败文案：原文放 `detail`；码在 `known` 里就带上（记录里的码是
/// `&'static str`），不在就让执行循环补总码，原码写进原文开头。
fn error_text(code: &str, message: &str, known: &[&'static str]) -> RunText {
    match known.iter().copied().find(|known| *known == code) {
        Some(known) => RunText::new(keys::NODE_ERROR)
            .with(params::DETAIL, message)
            .code(known),
        None => RunText::new(keys::NODE_ERROR).with(params::DETAIL, format!("{code}: {message}")),
    }
}

/// 按端口名拼输出。
fn outputs<const N: usize>(pairs: [(&str, Value); N]) -> Outputs {
    pairs
        .into_iter()
        .map(|(port, value)| (port.to_string(), value))
        .collect()
}

#[cfg(test)]
#[path = "nodes_tests.rs"]
mod tests;
