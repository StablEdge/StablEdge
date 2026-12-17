//! 图执行主循环（移植 `runEngine.ts::executeFlow`）。
//!
//! 按拓扑序逐个跑节点：有入边但没有激活入边的节点记跳过；节点失败或运行被取消立即停，剩下没跑的
//! 节点补记「跳过」（失败后）或「取消」（取消后），运行记录里不会有从没出现的节点。子图（iteration /
//! loop）经 [`super::registry::NodeCall::run_subflow`] 递归回到这里，节点 id 带 `{容器}/{第几轮}/` 前缀。

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::time::Instant;

use serde_json::Value;

use super::codes::{
    TASK_ENGINE_CANCELLED, TASK_ENGINE_NODE_FAILED, TASK_ENGINE_NODE_TIMEOUT,
    TASK_ENGINE_NODE_UNSUPPORTED,
};
use super::constants::{ACTIVE_PORTS_KEY, LOG_LEVEL_ERROR, LOG_LEVEL_INFO, WORKFLOW_LOG_NODE_ID};
use super::graph::{edge_is_active, resolve_inputs, topo_order};
use super::policy::{self, Policy, TimeoutSource};
use super::registry::{self, FlowOutputs, NodeCall, NodeError, Outputs};
use super::text::{keys, limit_text, params, seconds, RunText};
use crate::commands::task_storage::types::{TaskGraph, TaskRunStatus};

pub(crate) use super::run_env::{NodeHook, RunEnv};

/// 一层图的执行结果。
pub(crate) struct FlowResult {
    pub outputs: FlowOutputs,
    /// 本层失败的节点（本层 id，不带前缀）。
    pub failed_node_id: Option<String>,
    pub cancelled: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stop {
    Failed,
    Cancelled,
}

fn elapsed_ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn start_text(node_type: &str, policy: &Policy) -> RunText {
    match policy.timeout_ms {
        None => RunText::new(keys::NODE_START).with(params::NODE_TYPE, node_type),
        Some(ms) => RunText::new(keys::NODE_START_WITH_LIMIT)
            .with(params::NODE_TYPE, node_type)
            .with(params::LIMIT, limit_text(ms))
            .with(
                params::SOURCE_KEY,
                match policy.timeout_source {
                    Some(TimeoutSource::Config) => keys::LIMIT_SOURCE_CONFIG,
                    _ => keys::LIMIT_SOURCE_REGISTRY,
                },
            ),
    }
}

fn cancelled_text(node_type: &str, ms: u64) -> RunText {
    RunText::new(keys::NODE_CANCELLED)
        .with(params::NODE_TYPE, node_type)
        .with(params::SECONDS, seconds(ms))
        .with(params::REASON_KEY, keys::CANCEL_REASON_TASK)
}

/// 跑一层图。`prefix` 是子图前缀（顶层为空），`start_inputs` 交给 start 节点。
pub(crate) fn run_flow<'a>(
    env: &'a RunEnv,
    graph: &'a TaskGraph,
    prefix: String,
    start_inputs: Outputs,
) -> Pin<Box<dyn Future<Output = FlowResult> + Send + 'a>> {
    Box::pin(async move {
        let order = topo_order(graph);
        let mut outputs = FlowOutputs::new();
        let mut active_ports: HashMap<String, HashSet<String>> = HashMap::new();
        let mut skipped: HashSet<String> = HashSet::new();
        let mut settled: HashSet<String> = HashSet::new();
        let flow_started = Instant::now();
        let mut stopped: Option<Stop> = None;
        let mut failed_node: Option<(String, &'static str)> = None;
        let workflow_id = format!("{prefix}{WORKFLOW_LOG_NODE_ID}");

        for node_id in &order {
            if env.cancel.is_cancelled() {
                stopped = Some(Stop::Cancelled);
                break;
            }
            let Some(node) = graph.nodes.iter().find(|n| n.id() == node_id) else {
                continue;
            };
            let node_type = node.node_type();
            let full_id = format!("{prefix}{node_id}");
            // 迭代器不能跨过下面的 await 活着（filter 闭包的生命周期会让 future 失去 Send 的通用实现）。
            let (has_incoming, has_active) = {
                let mut incoming = graph.edges.iter().filter(|e| &e.to == node_id).peekable();
                let has_incoming = incoming.peek().is_some();
                let active = incoming.any(|e| edge_is_active(e, &skipped, &active_ports));
                (has_incoming, active)
            };
            settled.insert(node_id.clone());
            if has_incoming && !has_active {
                skipped.insert(node_id.clone());
                env.settle(&full_id, node_type, TaskRunStatus::Skipped, None, None);
                let text = RunText::new(keys::NODE_SKIPPED).with(params::NODE_TYPE, node_type);
                env.log(&full_id, LOG_LEVEL_INFO, &text);
                continue;
            }
            let inputs = resolve_inputs(node_id, &graph.edges, &outputs);
            let policy = policy::resolve(node);
            env.log(&full_id, LOG_LEVEL_INFO, &start_text(node_type, &policy));
            env.start(&full_id, node_type);

            let started = Instant::now();
            let result = match registry::executor_for(node_type) {
                Some(exec) => {
                    policy::run_with_policy(&policy, &env.cancel, || {
                        exec(NodeCall {
                            node,
                            node_id: &full_id,
                            inputs: &inputs,
                            outputs: &outputs,
                            start_inputs: &start_inputs,
                            env,
                        })
                    })
                    .await
                }
                None => Err(NodeError::Failed(
                    RunText::new(keys::NODE_UNSUPPORTED)
                        .with(params::NODE_TYPE, node_type)
                        .code(TASK_ENGINE_NODE_UNSUPPORTED),
                )),
            };
            let ms = elapsed_ms(started);
            match result {
                Ok(_) if env.cancel.is_cancelled() => {
                    // 节点正常返回了，但运行已被取消：结果不用，记成取消。
                    env.settle(&full_id, node_type, TaskRunStatus::Cancelled, None, None);
                    env.log(&full_id, LOG_LEVEL_INFO, &cancelled_text(node_type, ms));
                    stopped = Some(Stop::Cancelled);
                    break;
                }
                Ok(mut result) => {
                    if let Some(Value::Array(ports)) = result.shift_remove(ACTIVE_PORTS_KEY) {
                        let ports = ports
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect();
                        active_ports.insert(node_id.clone(), ports);
                    }
                    env.settle(
                        &full_id,
                        node_type,
                        TaskRunStatus::Succeeded,
                        None,
                        Some(&result),
                    );
                    let text = RunText::new(keys::NODE_DONE)
                        .with(params::NODE_TYPE, node_type)
                        .with(params::SECONDS, seconds(ms));
                    env.log(&full_id, LOG_LEVEL_INFO, &text);
                    outputs.insert(node_id.clone(), result);
                }
                Err(NodeError::Cancelled) => {
                    env.settle(&full_id, node_type, TaskRunStatus::Cancelled, None, None);
                    env.log(&full_id, LOG_LEVEL_INFO, &cancelled_text(node_type, ms));
                    stopped = Some(Stop::Cancelled);
                    break;
                }
                Err(NodeError::Timeout { limit_ms }) => {
                    let summary = RunText::new(keys::TIMEOUT_ERROR)
                        .with(params::LAYER_KEY, keys::LAYER_NODE)
                        .with(params::LIMIT, limit_text(limit_ms))
                        .code(TASK_ENGINE_NODE_TIMEOUT);
                    let status = TaskRunStatus::Timeout;
                    env.settle(&full_id, node_type, status, Some(summary.render()), None);
                    let text = RunText::new(keys::NODE_TIMEOUT)
                        .with(params::NODE_TYPE, node_type)
                        .with(params::LAYER_KEY, keys::LAYER_NODE)
                        .with(params::LIMIT, limit_text(limit_ms))
                        .with(params::SECONDS, seconds(ms));
                    env.log(&full_id, LOG_LEVEL_ERROR, &text);
                    failed_node = Some((node_id.clone(), node_type));
                    stopped = Some(Stop::Failed);
                    break;
                }
                Err(NodeError::Failed(reason)) => {
                    let reason = reason.or_code(TASK_ENGINE_NODE_FAILED);
                    let status = TaskRunStatus::Failed;
                    env.settle(&full_id, node_type, status, Some(reason.render()), None);
                    let text = RunText::new(keys::NODE_FAILED)
                        .with(params::NODE_TYPE, node_type)
                        .with(params::SECONDS, seconds(ms))
                        .with_text(params::MESSAGE, &reason);
                    env.log(&full_id, LOG_LEVEL_ERROR, &text);
                    failed_node = Some((node_id.clone(), node_type));
                    stopped = Some(Stop::Failed);
                    break;
                }
            }
        }

        if let Some(stop) = stopped {
            let (status, key) = match stop {
                Stop::Cancelled => (TaskRunStatus::Cancelled, keys::NODE_NOT_RUN_CANCELLED),
                Stop::Failed => (TaskRunStatus::Skipped, keys::NODE_NOT_RUN_FAILED),
            };
            for node_id in order.iter().filter(|id| !settled.contains(*id)) {
                let Some(node) = graph.nodes.iter().find(|n| n.id() == node_id) else {
                    continue;
                };
                let full_id = format!("{prefix}{node_id}");
                env.settle(&full_id, node.node_type(), status, None, None);
                let text = RunText::new(key).with(params::NODE_TYPE, node.node_type());
                env.log(&full_id, LOG_LEVEL_INFO, &text);
            }
        }
        let at = seconds(elapsed_ms(flow_started));
        let (level, end_text) = match (stopped, &failed_node) {
            (Some(Stop::Cancelled), _) => (
                LOG_LEVEL_INFO,
                RunText::new(keys::FLOW_CANCELLED)
                    .with(params::SECONDS, at)
                    .with(params::REASON_KEY, keys::CANCEL_REASON_TASK)
                    .code(TASK_ENGINE_CANCELLED),
            ),
            (Some(Stop::Failed), Some((_, node_type))) => (
                LOG_LEVEL_ERROR,
                RunText::new(keys::FLOW_FAILED)
                    .with(params::SECONDS, at)
                    .with(params::NODE_TYPE, *node_type),
            ),
            _ => (
                LOG_LEVEL_INFO,
                RunText::new(keys::FLOW_DONE).with(params::SECONDS, at),
            ),
        };
        env.log(&workflow_id, level, &end_text);
        FlowResult {
            outputs,
            failed_node_id: failed_node.map(|(id, _)| id),
            cancelled: env.cancel.is_cancelled(),
        }
    })
}

#[cfg(test)]
#[path = "executor_tests.rs"]
mod tests;
