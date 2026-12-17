//! 改图操作的纯函数实现（`builder/graphOpApplier.ts::applyTaskGraphOperation` 的 Rust 版）。
//!
//! 输入当前草稿和一次操作，输出改好的草稿（快照不改图时为 `None`）和回给模型的结果。失败时草稿
//! 不动（先在副本上改，成功才交出去）。节点 id、落点、结果形状、错误文字都与图形版逐一对齐，
//! 对照用例见 `src/features/task/__fixtures__/graphOpCases.json`。

use serde_json::{json, Map, Value};

use super::applier_edges::{self, EdgeEnds};
use super::codes::OpResult;
use super::constants::{args as arg, flow, ops, schedule};
use super::draft_types::{ChatTaskDraft, FlowNode, FlowPosition, TaskMeta};
use super::messages;
use super::ports;
use super::schema;
use super::validate::validate_config_keys;

/// 一次操作的结果：`draft` 为改好的草稿（只有改了图才有）。
pub(crate) struct Applied {
    pub draft: Option<ChatTaskDraft>,
    pub result: Value,
}

pub(crate) fn str_arg<'a>(args: &'a Map<String, Value>, key: &str) -> &'a str {
    args.get(key).and_then(Value::as_str).unwrap_or_default()
}

pub(crate) fn record_arg(args: &Map<String, Value>, key: &str) -> Map<String, Value> {
    args.get(key)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// 毫秒时间戳的 base36（`Date.now().toString(36)`）。
pub(crate) fn base36(mut value: u64) -> String {
    let radix = u64::from(super::constants::BASE36_RADIX);
    let mut digits = Vec::new();
    loop {
        let digit = u32::try_from(value % radix).unwrap_or_default();
        digits.push(std::char::from_digit(digit, super::constants::BASE36_RADIX).unwrap_or('0'));
        value /= radix;
        if value == 0 {
            break;
        }
    }
    digits.iter().rev().collect()
}

fn ends(args: &Map<String, Value>) -> EdgeEnds<'_> {
    EdgeEnds {
        source: str_arg(args, arg::FROM_NODE),
        source_port: str_arg(args, arg::FROM_PORT),
        target: str_arg(args, arg::TO_NODE),
        target_port: str_arg(args, arg::TO_PORT),
    }
}

/// 图快照（回给模型的 `graph`）：`{meta, nodes: [{id, type, config}], edges: [{from, fromPort, to, toPort}]}`。
pub(crate) fn snapshot(draft: &ChatTaskDraft) -> Value {
    let nodes: Vec<Value> = draft
        .nodes
        .iter()
        .map(|node| json!({"id": node.id, "type": node.data.node_type, "config": node.data.config}))
        .collect();
    let edges: Vec<Value> = draft
        .edges
        .iter()
        .map(|edge| {
            json!({
                "from": edge.source,
                "fromPort": edge.handle_from(),
                "to": edge.target,
                "toPort": edge.handle_to(),
            })
        })
        .collect();
    json!({"meta": draft.meta, "nodes": nodes, "edges": edges})
}

/// 套一次改图操作。`now_ms` 用来拼新节点 id（测试传固定值）。
pub(crate) fn apply(
    draft: &ChatTaskDraft,
    operation: &str,
    args: &Map<String, Value>,
    now_ms: u64,
) -> OpResult<Applied> {
    let mut next = draft.clone();
    let result = match operation {
        ops::SNAPSHOT => {
            return Ok(Applied {
                draft: None,
                result: snapshot(draft),
            })
        }
        ops::ADD_NODE => add_node(&mut next, args, now_ms)?,
        ops::REMOVE_NODE => remove_node(&mut next, str_arg(args, arg::NODE_ID))?,
        ops::UPDATE_NODE_CONFIG => update_config(&mut next, args)?,
        ops::CONNECT => {
            let edge_id = applier_edges::connect(&next.nodes, &mut next.edges, &ends(args))?;
            json!({"edgeId": edge_id})
        }
        ops::DISCONNECT => {
            applier_edges::disconnect(&mut next.edges, &ends(args))?;
            json!({"removed": true})
        }
        ops::SET_TASK_META => {
            next.meta = set_meta(&draft.meta, args)?;
            json!({"meta": next.meta})
        }
        other => return Err(messages::unknown_operation(other)),
    };
    Ok(Applied {
        draft: Some(next),
        result,
    })
}

fn add_node(draft: &mut ChatTaskDraft, args: &Map<String, Value>, now_ms: u64) -> OpResult<Value> {
    let node_type = str_arg(args, arg::NODE_TYPE);
    let spec = schema::node(node_type).ok_or_else(|| messages::unknown_node_type(node_type))?;
    let config = record_arg(args, arg::CONFIG);
    validate_config_keys(node_type, &config)?;
    if spec.invariants.unique && draft.nodes.iter().any(|n| n.data.node_type == node_type) {
        return Err(messages::unique_node(node_type));
    }
    let index = draft.nodes.len();
    let id = format!("{node_type}_{}_{index}", base36(now_ms));
    let offset = index as f64 * flow::NODE_POSITION_STEP;
    let corner = flow::NODE_POSITION_BASE + offset;
    let mut merged = spec.default_config();
    merged.extend(config);
    let position = FlowPosition {
        x: corner,
        y: corner,
    };
    let previous = draft
        .nodes
        .iter()
        .find(|n| n.id == str_arg(args, arg::AFTER))
        .cloned();
    draft
        .nodes
        .push(FlowNode::fresh(id.clone(), node_type, position, merged));
    let after = str_arg(args, arg::AFTER);
    if after.is_empty() {
        return Ok(json!({"nodeId": id}));
    }
    let from_port = previous.and_then(|node| {
        ports::effective_outputs(&node.data.node_type, &node.data.config)
            .into_iter()
            .next()
            .map(|port| port.id)
    });
    let to_port = spec.inputs.first().map(|port| port.id.clone());
    match (from_port, to_port) {
        (Some(from_port), Some(to_port)) => {
            let ends = EdgeEnds {
                source: after,
                source_port: &from_port,
                target: &id,
                target_port: &to_port,
            };
            applier_edges::connect(&draft.nodes, &mut draft.edges, &ends)?;
            Ok(json!({"nodeId": id, "connectedAfter": after}))
        }
        _ => Ok(json!({"nodeId": id})),
    }
}

fn remove_node(draft: &mut ChatTaskDraft, node_id: &str) -> OpResult<Value> {
    let node = draft
        .nodes
        .iter()
        .find(|n| n.id == node_id)
        .ok_or_else(|| messages::node_not_found(node_id))?;
    if schema::node(&node.data.node_type).is_some_and(|spec| spec.invariants.anchor) {
        return Err(messages::anchor_removal());
    }
    draft.nodes.retain(|n| n.id != node_id);
    draft
        .edges
        .retain(|e| e.source != node_id && e.target != node_id);
    Ok(json!({"nodeId": node_id}))
}

fn update_config(draft: &mut ChatTaskDraft, args: &Map<String, Value>) -> OpResult<Value> {
    let node_id = str_arg(args, arg::NODE_ID);
    let node = draft
        .nodes
        .iter_mut()
        .find(|n| n.id == node_id)
        .ok_or_else(|| messages::node_not_found(node_id))?;
    let patch = record_arg(args, arg::PATCH);
    validate_config_keys(&node.data.node_type, &patch)?;
    node.data.config.extend(patch);
    Ok(json!({"nodeId": node_id}))
}

fn set_meta(current: &TaskMeta, args: &Map<String, Value>) -> OpResult<TaskMeta> {
    let plan = record_arg(args, arg::SCHEDULE);
    let kind = match plan.get(arg::KIND) {
        None => None,
        Some(value) => match value.as_str() {
            Some(kind) if schedule::KINDS.contains(&kind) => Some(kind.to_owned()),
            _ => return Err(messages::schedule_kind()),
        },
    };
    let mut meta = current.clone();
    if let Some(name) = args.get(arg::NAME).and_then(Value::as_str) {
        meta.name = name.to_owned();
    }
    if let Some(description) = args.get(arg::DESCRIPTION).and_then(Value::as_str) {
        meta.description = description.to_owned();
    }
    if let Some(kind) = kind {
        meta.schedule_kind = kind;
    }
    if let Some(expr) = plan.get(arg::EXPR).and_then(Value::as_str) {
        meta.schedule_expr = expr.to_owned();
    }
    if let Some(enabled) = plan.get(arg::ENABLED).and_then(Value::as_bool) {
        meta.enabled = enabled;
    }
    Ok(meta)
}

#[cfg(test)]
#[path = "applier_tests.rs"]
mod tests;
