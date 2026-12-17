//! 图的执行顺序与输入解析（移植 `topology.ts` 与 `inputResolver.ts::resolveInputs`）。

use std::collections::{HashMap, HashSet, VecDeque};

use serde_json::Value;

use super::registry::{FlowOutputs, Outputs};
use crate::commands::task_storage::types::{TaskEdge, TaskGraph};

/// Kahn 拓扑序：入度表按「节点顺序，再补边上出现的未知目标」建立，零入度的按表序入队（FIFO）。
/// 成环的节点不出现在结果里（保存时已拒绝成环）。
pub(crate) fn topo_order(graph: &TaskGraph) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut in_degree: HashMap<String, usize> = HashMap::new();
    let mut adjacency: HashMap<String, Vec<String>> = HashMap::new();
    for node in &graph.nodes {
        let id = node.id().to_string();
        if in_degree.insert(id.clone(), 0).is_none() {
            ids.push(id.clone());
        }
        adjacency.insert(id, Vec::new());
    }
    for edge in &graph.edges {
        if let Some(next) = adjacency.get_mut(&edge.from) {
            next.push(edge.to.clone());
        }
        let degree = in_degree.entry(edge.to.clone()).or_insert_with(|| {
            ids.push(edge.to.clone());
            0
        });
        *degree += 1;
    }
    let mut queue: VecDeque<String> = ids
        .iter()
        .filter(|id| in_degree.get(*id) == Some(&0))
        .cloned()
        .collect();
    let mut sorted = Vec::with_capacity(ids.len());
    while let Some(current) = queue.pop_front() {
        if let Some(next_ids) = adjacency.get(&current) {
            for next in next_ids {
                if let Some(degree) = in_degree.get_mut(next) {
                    *degree = degree.saturating_sub(1);
                    if *degree == 0 {
                        queue.push_back(next.clone());
                    }
                }
            }
        }
        sorted.push(current);
    }
    sorted
}

/// 一条入边是否激活：源节点被跳过 → 不激活；源节点声明了激活出口 → 只有该出口的边激活。
pub(crate) fn edge_is_active(
    edge: &TaskEdge,
    skipped: &HashSet<String>,
    active_ports: &HashMap<String, HashSet<String>>,
) -> bool {
    if skipped.contains(&edge.from) {
        return false;
    }
    active_ports
        .get(&edge.from)
        .is_none_or(|ports| ports.contains(&edge.from_port))
}

/// 按入边把上游输出拉成本节点的输入；同一入口接了多条边时收成数组（按边的顺序）。
pub(crate) fn resolve_inputs(node_id: &str, edges: &[TaskEdge], outputs: &FlowOutputs) -> Outputs {
    let mut inputs = Outputs::new();
    let mut assigned: HashSet<&str> = HashSet::new();
    let mut multi: HashSet<&str> = HashSet::new();
    for edge in edges.iter().filter(|e| e.to == node_id) {
        let Some(source) = outputs.get(&edge.from) else {
            continue;
        };
        if edge.from_port.is_empty() || edge.to_port.is_empty() {
            continue;
        }
        let Some(value) = source.get(&edge.from_port) else {
            continue;
        };
        let port = edge.to_port.as_str();
        if !assigned.contains(port) {
            inputs.insert(port.to_string(), value.clone());
        } else {
            // 原地改，保持键序（`preserve_order` 下 `remove` 会挪动后面的键）。
            let is_multi = multi.contains(port);
            if let Some(slot) = inputs.get_mut(port) {
                match slot {
                    Value::Array(items) if is_multi => items.push(value.clone()),
                    other => {
                        let previous = other.take();
                        *other = Value::Array(vec![previous, value.clone()]);
                    }
                }
            }
            multi.insert(port);
        }
        assigned.insert(port);
    }
    inputs
}

#[cfg(test)]
#[path = "graph_tests.rs"]
mod tests;
