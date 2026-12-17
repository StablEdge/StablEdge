//! 画布形状（草稿）⇄ 任务中心的 typed `TaskGraph`（前端 `graphAdapter.ts` 与 `nodeSpec.ts` 的换形）。
//!
//! - 配置：画布用 runner 键（`system_prompt`），存盘用 wire 键（`systemPrompt`），字段表来自
//!   [`super::schema`]；`persist = false` 的（`sourceDraft`）不存盘。
//! - 坐标：有存盘坐标用存盘的，没有按最长路径分层补齐（老图打开不被打回直排）。

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use super::codes::{OpError, OpResult, TASK_GRAPH_OP_INVALID};
use super::constants::{
    field_kinds, flow, CLAUSE_LEFT, CLAUSE_OPERATOR, CLAUSE_RIGHT, CONDITION_OPERATORS,
    CONDITION_OPERATOR_DEFAULT,
};
use super::draft_types::{FlowEdge, FlowNode, FlowPosition};
use super::messages;
use super::ports;
use super::schema::{self, FieldSpec};
use crate::commands::task_storage::types::{TaskEdge, TaskGraph, TaskNode, TaskNodeLayout};

/// JS 整数精度上限（2^53）：以内的整数值按整数写出，存盘的 `u32` 字段才解析得了。
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_992.0;
const KEY_TYPE: &str = "type";
const KEY_ID: &str = "id";
const KEY_CONFIG: &str = "config";

/// `Number(value)` 的近似：数字原样，字符串去空白后解析（空串为 0），布尔 1 / 0；其余为 NaN（`None`）。
fn js_number(value: &Value) -> Option<f64> {
    let number = match value {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) if s.trim().is_empty() => 0.0,
        Value::String(s) => s.trim().parse::<f64>().ok()?,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Null => 0.0,
        _ => return None,
    };
    number.is_finite().then_some(number)
}

fn number_value(number: f64) -> Value {
    if number.fract() == 0.0 && number.abs() < MAX_SAFE_INTEGER {
        // 上面已限定在安全整数范围内，转换不丢精度。
        Value::from(number as i64)
    } else {
        Value::from(number)
    }
}

fn wire_value(field: &FieldSpec, value: Value) -> Value {
    if field.nullable && (value.is_null() || value.as_str() == Some("")) {
        return Value::Null;
    }
    match field.kind.as_str() {
        field_kinds::NUMBER => match js_number(&value) {
            Some(number) => number_value(number),
            None if field.nullable => Value::Null,
            None => field.default.clone(),
        },
        field_kinds::STRING_LIST => match value {
            Value::Array(items) => Value::Array(
                items
                    .into_iter()
                    .map(|item| Value::from(js_string(&item)))
                    .collect(),
            ),
            _ => json!([]),
        },
        field_kinds::RECORD | field_kinds::GRAPH => match value {
            Value::Object(_) => value,
            _ => json!({}),
        },
        field_kinds::FIELDS | field_kinds::CLAUSES => match value {
            Value::Array(_) => value,
            _ => json!([]),
        },
        _ => match value {
            Value::String(_) => value,
            other => Value::from(js_string(&other)),
        },
    }
}

/// `String(value)` 的近似（`null` 为空串，同 `String(v ?? "")`）。
fn js_string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// runner 配置 → wire 配置（`runnerConfigToWire`）。未知节点类型报错。
pub(crate) fn runner_to_wire(
    node_type: &str,
    config: &Map<String, Value>,
) -> OpResult<Map<String, Value>> {
    let spec = schema::node(node_type).ok_or_else(|| messages::unknown_node_type(node_type))?;
    Ok(spec
        .fields
        .iter()
        .filter(|(_, field)| field.persist)
        .map(|(key, field)| {
            let raw = config
                .get(key)
                .filter(|value| !value.is_null())
                .cloned()
                .unwrap_or_else(|| field.default.clone());
            (field.wire_key.clone(), wire_value(field, raw))
        })
        .collect())
}

fn normalize_clauses(value: Value) -> Value {
    let Value::Array(items) = value else {
        return value;
    };
    let text = |item: &Value, key: &str| {
        Value::from(item.get(key).and_then(Value::as_str).unwrap_or_default())
    };
    Value::Array(
        items
            .iter()
            .map(|item| {
                let operator = item
                    .get(CLAUSE_OPERATOR)
                    .and_then(Value::as_str)
                    .filter(|op| CONDITION_OPERATORS.contains(op))
                    .unwrap_or(CONDITION_OPERATOR_DEFAULT);
                json!({
                    CLAUSE_LEFT: text(item, CLAUSE_LEFT),
                    CLAUSE_OPERATOR: operator,
                    CLAUSE_RIGHT: text(item, CLAUSE_RIGHT),
                })
            })
            .collect(),
    )
}

/// wire 配置 → runner 配置（`wireConfigToRunner`）。未知节点类型原样返回。
pub(crate) fn wire_to_runner(node_type: &str, wire: &Map<String, Value>) -> Map<String, Value> {
    let Some(spec) = schema::node(node_type) else {
        return wire.clone();
    };
    spec.fields
        .iter()
        .map(|(key, field)| {
            let value = if field.persist {
                wire.get(&field.wire_key)
                    .filter(|value| !value.is_null())
                    .cloned()
                    .unwrap_or_else(|| field.default.clone())
            } else {
                field.default.clone()
            };
            let value = if field.kind == field_kinds::CLAUSES {
                normalize_clauses(value)
            } else {
                value
            };
            (key.clone(), value)
        })
        .collect()
}

/// 画布节点 / 连线 → typed `TaskGraph`（`flowToTaskGraph`）。
pub(crate) fn flow_to_task_graph(nodes: &[FlowNode], edges: &[FlowEdge]) -> OpResult<TaskGraph> {
    let mut typed = Vec::with_capacity(nodes.len());
    for node in nodes {
        let config = runner_to_wire(&node.data.node_type, &node.data.config)?;
        let value = json!({KEY_TYPE: node.data.node_type, KEY_ID: node.id, KEY_CONFIG: config});
        let parsed: TaskNode = serde_json::from_value(value).map_err(|error| {
            OpError::new(TASK_GRAPH_OP_INVALID, format!("{}: {error}", node.id))
        })?;
        typed.push(parsed);
    }
    let edges = edges
        .iter()
        .map(|edge| TaskEdge {
            from: edge.source.clone(),
            from_port: edge.port_from(flow::DEFAULT_PORT),
            to: edge.target.clone(),
            to_port: edge.port_to(flow::DEFAULT_PORT),
        })
        .collect();
    let layout = nodes
        .iter()
        .map(|node| {
            let at = TaskNodeLayout {
                x: node.position.x,
                y: node.position.y,
            };
            (node.id.clone(), at)
        })
        .collect();
    Ok(TaskGraph {
        nodes: typed,
        edges,
        layout,
    })
}

/// 最长路径分层布局（`layoutPositions`）：同层纵向排开。
fn layout_positions(ids: &[String], edges: &[TaskEdge]) -> HashMap<String, FlowPosition> {
    let mut level: HashMap<&str, usize> = ids.iter().map(|id| (id.as_str(), 0)).collect();
    // 松弛 |V| 轮足以收敛（保存侧已拒环，上限防死循环）。
    for _ in 0..ids.len() {
        let mut changed = false;
        for edge in edges {
            let next = level.get(edge.from.as_str()).copied().unwrap_or(0) + 1;
            if next > level.get(edge.to.as_str()).copied().unwrap_or(0) {
                level.insert(edge.to.as_str(), next);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let mut rows: HashMap<usize, usize> = HashMap::new();
    let mut positions = HashMap::new();
    for id in ids {
        let lv = level.get(id.as_str()).copied().unwrap_or(0);
        let row = rows.entry(lv).or_insert(0);
        let at = FlowPosition {
            x: flow::LAYOUT_MARGIN_X + lv as f64 * flow::LAYOUT_COL_WIDTH,
            y: flow::LAYOUT_MARGIN_Y + *row as f64 * flow::LAYOUT_ROW_HEIGHT,
        };
        *row += 1;
        positions.insert(id.clone(), at);
    }
    positions
}

/// typed `TaskGraph` → 画布节点 / 连线（`taskGraphToFlow`）。
pub(crate) fn task_graph_to_flow(graph: &TaskGraph) -> (Vec<FlowNode>, Vec<FlowEdge>) {
    let ids: Vec<String> = graph.nodes.iter().map(|n| n.id().to_owned()).collect();
    let fallback = layout_positions(&ids, &graph.edges);
    let nodes: Vec<FlowNode> = graph
        .nodes
        .iter()
        .map(|node| {
            let node_type = node.node_type();
            let wire = serde_json::to_value(node)
                .ok()
                .and_then(|value| value.get(KEY_CONFIG).and_then(Value::as_object).cloned())
                .unwrap_or_default();
            let position = graph
                .layout
                .get(node.id())
                .map(|at| FlowPosition { x: at.x, y: at.y })
                .or_else(|| fallback.get(node.id()).copied())
                .unwrap_or_default();
            let config = wire_to_runner(node_type, &wire);
            FlowNode::fresh(node.id().to_owned(), node_type, position, config)
        })
        .collect();
    let edges = graph
        .edges
        .iter()
        .map(|edge| {
            let data_type = nodes
                .iter()
                .find(|node| node.id == edge.from)
                .and_then(|node| {
                    ports::effective_outputs(&node.data.node_type, &node.data.config)
                        .into_iter()
                        .find(|port| port.id == edge.from_port)
                })
                .map_or_else(|| flow::DATA_TYPE_ANY.to_owned(), |port| port.data_type);
            FlowEdge::fresh(
                &edge.from,
                &edge.from_port,
                &edge.to,
                &edge.to_port,
                &data_type,
            )
        })
        .collect();
    (nodes, edges)
}

#[cfg(test)]
#[path = "convert_tests.rs"]
mod tests;
