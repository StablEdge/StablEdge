//! llm：经 DAB 流式对话接口调一次模型（同 `flow/nodes/runners/llm.ts`）。
//!
//! - 模型同 agent 节点：显式选定且当前可用，否则 `runner.modelRequired`（`TASK_ENGINE_MODEL_REQUIRED`）；
//! - 输入拼装见 [`super::llm_input`]，至少要有文本或图片，否则 `runner.llmNoInput`；
//! - 每个节点一个 `quota_request_id`，重试沿用（[`RunEnv::quota_request_id`]）；
//! - 凭据问题 → `TASK_ENGINE_LLM_AUTH`；开流前报用量没法落账 → `TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE`；
//!   其余失败记 error `runner.llmStreamError{detail}` 后以 `runner.llmFailed(WithImage)` 失败；
//! - 额度：有快照记 `hostRun.llmQuota`（金额原样），没有记 `hostRun.llmQuotaUnknown`，流尾报用量未落账记
//!   warn；不发 `account.quota_changed`；
//! - 输出 `{text, structured}`：`outputFormat = structured` 时按 JSON 解析一次，失败退回原文。
//!
//! [`RunEnv::quota_request_id`]: crate::task_engine::executor::RunEnv::quota_request_id

use serde_json::{json, Value};

use super::llm_input::{image_url, messages, request_params, user_text};
use super::{host_state, mismatch, outputs};
use crate::commands::task_storage::types::TaskNode;
use crate::task_engine::codes::{TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE, TASK_ENGINE_LLM_AUTH};
use crate::task_engine::constants::{ports, LOG_LEVEL_ERROR, LOG_LEVEL_INFO, LOG_LEVEL_WARN};
use crate::task_engine::llm_constants::{body, quota};
use crate::task_engine::llm_stream::{self, LlmFailure, LlmReply};
use crate::task_engine::node_constants::node_ports;
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::template::resolve_string;
use crate::task_engine::text::{keys, params, RunText};

fn failure_error(call: &NodeCall<'_>, failure: LlmFailure, has_image: bool) -> NodeError {
    let coded = |detail: String, code| {
        NodeError::Failed(
            RunText::new(keys::NODE_ERROR)
                .with(params::DETAIL, detail)
                .code(code),
        )
    };
    match failure {
        LlmFailure::Auth(detail) => coded(detail, TASK_ENGINE_LLM_AUTH),
        LlmFailure::AccountingUnavailable(detail) => {
            coded(detail, TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE)
        }
        LlmFailure::Failed(detail) => {
            let logged = RunText::new(keys::LLM_STREAM_ERROR).with(params::DETAIL, detail.clone());
            call.log(LOG_LEVEL_ERROR, &logged);
            let key = if has_image {
                keys::LLM_FAILED_WITH_IMAGE
            } else {
                keys::LLM_FAILED
            };
            NodeError::Failed(RunText::new(key).with(params::DETAIL, detail))
        }
    }
}

/// 额度那一行日志（纯函数，单测用）。
fn quota_text(reply: &LlmReply) -> (&'static str, RunText) {
    if reply.accounting_pending {
        let text =
            RunText::new(keys::LLM_ACCOUNTING_PENDING).code(TASK_ENGINE_LLM_ACCOUNTING_UNAVAILABLE);
        return (LOG_LEVEL_WARN, text);
    }
    let Some(snapshot) = &reply.quota else {
        return (LOG_LEVEL_INFO, RunText::new(keys::LLM_QUOTA_UNKNOWN));
    };
    let field = |name: &str| snapshot.get(name).cloned().unwrap_or(Value::Null);
    let text = RunText::new(keys::LLM_QUOTA)
        .with(params::USED, field(quota::USED))
        .with(params::REMAINING, field(quota::REMAINING))
        .with(params::BUDGET, field(quota::BUDGET));
    (LOG_LEVEL_INFO, text)
}

/// 输出（纯函数，单测用）。
fn settle(text: String, output_format: Option<&str>) -> Outputs {
    let structured = if output_format == Some(body::OUTPUT_STRUCTURED) {
        serde_json::from_str(&text).unwrap_or_else(|_| Value::String(text.clone()))
    } else {
        Value::String(text.clone())
    };
    outputs([
        (ports::TEXT, Value::String(text)),
        (node_ports::STRUCTURED, structured),
    ])
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Llm { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let state = host_state()?;
        let available = crate::commands::agent::models::enabled_model_keys(state).await;
        let model_key = super::agent::model_key(Some(&config.model), &available)?;
        let system =
            resolve_string(&config.system_prompt, call.outputs).map_err(NodeError::Failed)?;
        let prompt = resolve_string(&config.prompt, call.outputs).map_err(NodeError::Failed)?;
        let text = user_text(call.inputs, &prompt);
        let image = image_url(call.inputs, call.outputs)
            .await
            .map_err(NodeError::Failed)?;
        if text.trim().is_empty() && image.is_none() {
            return Err(NodeError::Failed(RunText::new(keys::LLM_NO_INPUT)));
        }
        if image.is_some() {
            call.log(LOG_LEVEL_INFO, &RunText::new(keys::LLM_WITH_IMAGE));
        }
        let calling = RunText::new(keys::LLM_CALLING).with(params::MODEL, model_key.as_str());
        call.log(LOG_LEVEL_INFO, &calling);
        let request = json!({
            body::MODEL_KEY: model_key,
            body::MESSAGES: messages(&system, &text, image.as_deref()),
            body::PARAMS: request_params(config),
            body::QUOTA_REQUEST_ID: call.env.quota_request_id(call.node_id),
        });
        let reply = llm_stream::stream_chat(state, &request)
            .await
            .map_err(|failure| failure_error(&call, failure, image.is_some()))?;
        let (level, quota_line) = quota_text(&reply);
        call.log(level, &quota_line);
        let chars = reply.text.encode_utf16().count();
        call.log(
            LOG_LEVEL_INFO,
            &RunText::new(keys::LLM_DONE).with(params::CHARS, chars),
        );
        Ok(settle(reply.text, config.output_format.as_deref()))
    })
}

#[cfg(test)]
#[path = "llm_tests.rs"]
mod tests;
