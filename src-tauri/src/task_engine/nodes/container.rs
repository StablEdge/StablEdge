//! 带子图的原生节点：iteration（逐项跑子图）与 loop（反复跑子图直到跳出条件成立）。
//!
//! 每轮子图都是独立的一层（自己的输出表），节点 id 带 `{本节点}/{第几轮}/` 前缀写进记录。

use serde_json::Value;

use super::mismatch;
use crate::commands::task_storage::types::{IterationErrorStrategy, TaskGraph, TaskNode};
use crate::task_engine::condition::clauses_match;
use crate::task_engine::constants::{ports, ITERATION_MAX, ITERATION_MIN, LOOP_MAX, LOOP_MIN};
use crate::task_engine::registry::{FlowOutputs, NodeCall, NodeError, NodeFuture, Outputs};
use crate::task_engine::template::resolve_value;
use crate::task_engine::text::{keys, params, RunText};

/// 子图里 end 节点的 `result`（没有 end 或 end 没跑到 → `None`）。
fn end_result(graph: &TaskGraph, outputs: &FlowOutputs) -> Option<Value> {
    let end = graph
        .nodes
        .iter()
        .find(|node| matches!(node, TaskNode::End { .. }))?;
    outputs.get(end.id())?.get(ports::RESULT).cloned()
}

fn round_failed(key: &'static str, round: usize, node: String) -> NodeError {
    NodeError::Failed(
        RunText::new(key)
            .with(params::INDEX, round)
            .with(params::NODE, node),
    )
}

/// iteration：`items` 输入（缺省解析配置里的 `items`）必须是数组，逐项跑子图，起始输入
/// `{item, index}`；输出 `{results, count}`。某轮失败时按 `errorStrategy` 终止或记 `null` 继续。
pub(super) fn iteration(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Iteration { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let items = match call.inputs.get(ports::ITEMS) {
            Some(value) if !value.is_null() => value.clone(),
            _ => resolve_value(&config.items, call.outputs).map_err(NodeError::Failed)?,
        };
        let Value::Array(items) = items else {
            return Err(NodeError::Failed(RunText::new(keys::ITERATION_NOT_ARRAY)));
        };
        let max = config.max_iterations.clamp(ITERATION_MIN, ITERATION_MAX);
        if items.len() > usize::try_from(max).unwrap_or(usize::MAX) {
            return Err(NodeError::Failed(
                RunText::new(keys::ITERATION_TOO_MANY)
                    .with(params::COUNT, items.len())
                    .with(params::MAX, max),
            ));
        }
        let mut results = Vec::with_capacity(items.len());
        for (index, item) in items.into_iter().enumerate() {
            if call.cancelled() {
                break;
            }
            let mut start = Outputs::new();
            start.insert(ports::ITEM.to_string(), item);
            start.insert(ports::INDEX.to_string(), Value::from(index));
            let run = call.run_subflow(&config.subgraph, index, start).await;
            match run.failed_node_id {
                Some(node) if config.error_strategy == IterationErrorStrategy::Terminate => {
                    return Err(round_failed(keys::ITERATION_FAILED, index + 1, node));
                }
                Some(_) => results.push(Value::Null),
                None => {
                    results.push(end_result(&config.subgraph, &run.outputs).unwrap_or(Value::Null))
                }
            }
        }
        let count = results.len();
        let mut out = Outputs::new();
        out.insert(ports::RESULTS.to_string(), Value::Array(results));
        out.insert(ports::COUNT.to_string(), Value::from(count));
        Ok(out)
    })
}

/// loop：起始输入 `{previous, pass}`，`previous` 先是 `input` 输入、之后是上一轮子图 end 的结果；
/// 每轮后按跳出条件判断（左值为空时比 `previous`）。输出 `{output, passes}`。任一轮失败即失败。
pub(super) fn run_loop(call: NodeCall<'_>) -> NodeFuture<'_> {
    Box::pin(async move {
        let TaskNode::Loop { config, .. } = call.node else {
            return Err(mismatch(&call));
        };
        let max = config.max_loops.clamp(LOOP_MIN, LOOP_MAX);
        let mut previous = call.inputs.get(ports::INPUT).cloned();
        let mut passes: u32 = 0;
        while passes < max {
            if call.cancelled() {
                break;
            }
            let pass = usize::try_from(passes).unwrap_or(usize::MAX);
            let mut start = Outputs::new();
            if let Some(previous) = &previous {
                start.insert(ports::PREVIOUS.to_string(), previous.clone());
            }
            start.insert(ports::PASS.to_string(), Value::from(passes));
            let run = call.run_subflow(&config.subgraph, pass, start).await;
            if let Some(node) = run.failed_node_id {
                return Err(round_failed(keys::LOOP_FAILED, pass + 1, node));
            }
            previous = end_result(&config.subgraph, &run.outputs);
            let should_break = !config.break_conditions.is_empty()
                && clauses_match(
                    config.logical_operator,
                    &config.break_conditions,
                    previous.as_ref(),
                    &run.outputs,
                )
                .map_err(NodeError::Failed)?;
            passes += 1;
            if should_break {
                break;
            }
        }
        let mut out = Outputs::new();
        if let Some(previous) = previous {
            out.insert(ports::OUTPUT.to_string(), previous);
        }
        out.insert(ports::PASSES.to_string(), Value::from(passes));
        Ok(out)
    })
}
