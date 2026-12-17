//! agent：一轮无人值守隐藏对话（同 `task/runners/agentNode.ts` + `agentStream.ts`）。
//!
//! - 模型：去空白后为空、`auto` 或不在当前可用模型里 → `runner.modelRequired`（`TASK_ENGINE_MODEL_REQUIRED`）；
//! - 思考：`thinking = off` 强制关；否则配了档位就开并带档位，没配不表态（宿主不按模型能力校验档位）；
//! - 对话 id `task-{runId}-{nodeId}`（子图作用域里的 `/` 等换成 `-`），流 id `{对话 id}-stream`；
//! - 本轮被超时 / 取消打断时（future 被丢弃）向宿主发中止，原因记 `task_timeout` / `task_cancel`；
//! - 收尾帧是中止但不是本任务发起 → 记 warn `runner.agentAbortedByHost`，节点按取消收尾；
//! - 成功登记 `threadRef` / 产物 / 摘要，输出 `{trigger, summary}`；摘要 = harness 摘要去空白，
//!   为空时取正文去空白后末尾 [`SUMMARY_FALLBACK_MAX`] 个码元。

use std::sync::Arc;

use serde_json::Value;

use super::{error_text, host_state, mismatch, outputs};
use crate::commands::agent::abort::agent_abort_stream_inner;
use crate::commands::agent::stop_reason::StopReason;
use crate::commands::agent::task_turn::{self, TaskTurn, TaskTurnFailure, TaskTurnReply};
use crate::commands::task_storage::types::{AgentNodeConfig, TaskNode, TaskRunArtifact};
use crate::task_engine::active::CancelToken;
use crate::task_engine::codes::TASK_ENGINE_MODEL_REQUIRED;
use crate::task_engine::constants::{ports, LOG_LEVEL_INFO, LOG_LEVEL_WARN};
use crate::task_engine::node_constants::{
    node_ports, AGENT_STREAM_SUFFIX, AGENT_THREAD_ID_FILL, AGENT_THREAD_PREFIX,
    DEFAULT_UNATTENDED_PROFILE, SUMMARY_FALLBACK_MAX, THINKING_OFF,
};
use crate::task_engine::preflight::model_selected;
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture};
use crate::task_engine::template::resolve_string;
use crate::task_engine::text::{keys, params, RunText};
use crate::task_engine::trace::StepDetail;

const LOG_TARGET: &str = "stabledge::task_engine::agent";

/// 节点用的模型：必须显式选定且当前可用（llm 节点同口径）。
pub(super) fn model_key(
    configured: Option<&str>,
    available: &[String],
) -> Result<String, NodeError> {
    let key = configured.unwrap_or_default().trim();
    if model_selected(key) && available.iter().any(|known| known == key) {
        return Ok(key.to_string());
    }
    Err(NodeError::Failed(
        RunText::new(keys::MODEL_REQUIRED).code(TASK_ENGINE_MODEL_REQUIRED),
    ))
}

/// 思考配置 → 请求的 `(enable_thinking, reasoning_effort)`（三态，同 `resolveThinkingWire`）。
fn thinking_wire(config: &AgentNodeConfig) -> (Option<bool>, Option<String>) {
    if config.thinking.as_deref() == Some(THINKING_OFF) {
        return (Some(false), None);
    }
    match config.reasoning_effort.as_deref().map(str::trim) {
        Some(effort) if !effort.is_empty() => (Some(true), Some(effort.to_string())),
        _ => (None, None),
    }
}

/// `task-{runId}-{nodeId}`：只留字母数字、`-`、`_`。
fn thread_id_of(run_id: &str, node_id: &str) -> String {
    format!("{AGENT_THREAD_PREFIX}{run_id}-{node_id}")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                AGENT_THREAD_ID_FILL
            }
        })
        .collect()
}

/// 末尾至多 `max` 个 UTF-16 码元（同 JS `slice(-max)`，不切开代理对）。
fn tail_utf16(text: &str, max: usize) -> &str {
    let mut units = 0;
    for (index, c) in text.char_indices().rev() {
        units += c.len_utf16();
        if units > max {
            return &text[index + c.len_utf8()..];
        }
    }
    text
}

fn summary_of(reply: &TaskTurnReply) -> String {
    match reply.summary.trim() {
        "" => tail_utf16(reply.text.trim(), SUMMARY_FALLBACK_MAX).to_string(),
        summary => summary.to_string(),
    }
}

/// 本轮被打断（future 被丢弃）时向宿主发中止；正常收尾前 [`AbortOnDrop::disarm`]。
struct AbortOnDrop {
    stream_id: String,
    cancel: Arc<CancelToken>,
    armed: bool,
}

impl AbortOnDrop {
    fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        // 运行取消先到就是任务取消，否则是节点超时。
        let reason = if self.cancel.is_cancelled() {
            StopReason::TaskCancel
        } else {
            StopReason::TaskTimeout
        };
        let stream_id = self.stream_id.clone();
        crate::runtime::spawn_background(async move {
            let Some(state) = crate::host::try_app_state() else {
                return;
            };
            if let Err(error) = agent_abort_stream_inner(state, Some(stream_id), Some(reason)).await
            {
                tracing::warn!(target: LOG_TARGET, code = %error.code, "task agent abort failed");
            }
        });
    }
}

fn failure_error(call: &NodeCall<'_>, failure: TaskTurnFailure) -> NodeError {
    match failure {
        TaskTurnFailure::AbortedByHost => {
            call.log(LOG_LEVEL_WARN, &RunText::new(keys::AGENT_ABORTED_BY_HOST));
            NodeError::Cancelled
        }
        TaskTurnFailure::Stream(detail) => {
            NodeError::Failed(RunText::new(keys::AGENT_STREAM_ERROR).with(params::DETAIL, detail))
        }
        TaskTurnFailure::Command(error) => {
            NodeError::Failed(error_text(&error.code, &error.message, &[]))
        }
    }
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Agent { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let state = host_state()?;
        let available = crate::commands::agent::models::enabled_model_keys(state).await;
        let model_key = model_key(config.model_key.as_deref(), &available)?;
        let prompt = resolve_string(&config.prompt, call.outputs).map_err(NodeError::Failed)?;
        let (enable_thinking, reasoning_effort) = thinking_wire(config);
        let thread_id = thread_id_of(&call.env.run_id, call.node_id);
        let stream_id = format!("{thread_id}{AGENT_STREAM_SUFFIX}");
        let guard = AbortOnDrop {
            stream_id: stream_id.clone(),
            cancel: call.env.cancel.clone(),
            armed: true,
        };
        let turn = TaskTurn {
            thread_id: thread_id.clone(),
            stream_id,
            title: call.node.node_type().to_string(),
            prompt,
            model_key,
            allowed_tools: config.allowed_tools.clone(),
            unattended_profile: config
                .unattended_profile
                .clone()
                .unwrap_or_else(|| DEFAULT_UNATTENDED_PROFILE.to_string()),
            enable_thinking,
            reasoning_effort,
        };
        let outcome = task_turn::run(state, turn).await;
        guard.disarm();
        let reply = outcome.map_err(|failure| failure_error(&call, failure))?;
        let summary = summary_of(&reply);
        call.attach(StepDetail {
            thread_ref: Some(thread_id),
            artifacts: reply
                .artifacts
                .into_iter()
                .map(|artifact| TaskRunArtifact {
                    file_name: artifact.file_name,
                    stored_path: artifact.stored_path,
                    kind: None,
                    metadata: None,
                })
                .collect(),
            agent_summary: Some(summary.clone()),
            ..StepDetail::default()
        });
        call.log(LOG_LEVEL_INFO, &RunText::new(keys::AGENT_DONE));
        Ok(outputs([
            (ports::TRIGGER, Value::Bool(true)),
            (node_ports::SUMMARY, Value::String(summary)),
        ]))
    })
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;
