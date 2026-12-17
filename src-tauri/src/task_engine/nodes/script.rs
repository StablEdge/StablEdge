//! script：经 [`task_exec_core::exec_script`] 跑节点脚本（同 `task/runners/script.ts`）。
//!
//! - 先把退出码 / stdout / stderr / 截断登记进节点记录（超时时退出码为空），再判结果；
//! - 宿主报超时（`outcome.reason = timeout`）→ 节点超时，上限取 `wait_secs`；
//! - 退出码非 0 → 节点失败，带 stderr（为空用 stdout）去空白后的前 [`STDERR_SNIPPET_MAX`] 个码元；
//! - 成功输出 `{trigger, stdout, exitCode, truncated}`。

use serde_json::Value;

use super::basic::truncate_utf16;
use super::{error_text, host_state, mismatch, outputs};
use crate::commands::task_exec_core::{self, TaskNodeExecResult, TASK_EXEC_FAILED};
use crate::commands::task_storage::types::TaskNode;
use crate::task_engine::constants::{ports, LOG_LEVEL_INFO, MS_PER_SECOND};
use crate::task_engine::node_constants::{node_ports, STDERR_SNIPPET_MAX};
use crate::task_engine::registry::{NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::text::{keys, params, RunText};
use crate::task_engine::trace::StepDetail;
use crate::terminal::outcome::ShellEndReason;

/// 失败文案：有输出片段时带上。
fn exit_text(result: &TaskNodeExecResult) -> RunText {
    let source = if result.stderr.is_empty() {
        &result.stdout
    } else {
        &result.stderr
    };
    let snippet = truncate_utf16(source.trim().to_string(), STDERR_SNIPPET_MAX);
    if snippet.is_empty() {
        RunText::new(keys::SCRIPT_EXIT).with(params::CODE, result.exit_code)
    } else {
        RunText::new(keys::SCRIPT_EXIT_OUTPUT)
            .with(params::CODE, result.exit_code)
            .with(params::DETAIL, snippet)
    }
}

/// 宿主结果 → 节点结果（纯函数，单测用）。
fn settle(result: TaskNodeExecResult) -> Result<Outputs, NodeError> {
    if result.outcome.reason == ShellEndReason::Timeout {
        let secs = result.outcome.wait_secs.unwrap_or_default();
        return Err(NodeError::Timeout {
            limit_ms: secs.saturating_mul(MS_PER_SECOND),
        });
    }
    if result.exit_code != 0 {
        return Err(NodeError::Failed(exit_text(&result)));
    }
    Ok(outputs([
        (ports::TRIGGER, Value::Bool(true)),
        (node_ports::STDOUT, Value::String(result.stdout)),
        (node_ports::EXIT_CODE, Value::from(result.exit_code)),
        (node_ports::TRUNCATED, Value::Bool(result.truncated)),
    ]))
}

pub(crate) fn run(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Script { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let state = host_state()?;
        let env = call.env;
        let result =
            task_exec_core::exec_script(state, &env.task_id, &env.run_id, call.node_id, config)
                .await
                .map_err(|error| {
                    NodeError::Failed(error_text(&error.code, &error.message, &[TASK_EXEC_FAILED]))
                })?;
        call.attach(StepDetail {
            exit_code: result.outcome.code,
            stdout: Some(result.stdout.clone()),
            stderr: Some(result.stderr.clone()),
            truncated: Some(result.truncated),
            ..StepDetail::default()
        });
        let out = settle(result)?;
        call.log(LOG_LEVEL_INFO, &RunText::new(keys::SCRIPT_DONE));
        Ok(out)
    })
}

#[cfg(test)]
#[path = "script_tests.rs"]
mod tests;
