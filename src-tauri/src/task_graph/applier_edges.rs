//! 连线的增删（`graphOpApplier.ts::connect` / disconnect 分支、`connectionRules.ts::wouldCreateCycle`）。

use std::collections::{HashMap, HashSet};

use super::codes::OpResult;
use super::constants::flow;
use super::draft_types::{FlowEdge, FlowNode};
use super::messages;
use super::ports::{self, can_connect};
use super::schema::PortSpec;

/// 一条连线的两端（操作参数里的 `from_node` / `from_port` / `to_node` / `to_port`）。
pub(crate) struct EdgeEnds<'a> {
    pub source: &'a str,
    pub source_port: &'a str,
    pub target: &'a str,
    pub target_port: &'a str,
}

fn find_port(nodes: &[FlowNode], node_id: &str, port_id: &str, output: bool) -> Option<PortSpec> {
    let node = nodes.iter().find(|node| node.id == node_id)?;
    let ports = if output {
        ports::effective_outputs(&node.data.node_type, &node.data.config)
    } else {
        ports::inputs(&node.data.node_type)
    };
    ports.into_iter().find(|port| port.id == port_id)
}

/// 加上 `source → target` 这条边后，从 `target` 出发能不能走出环（DFS，同前端）。
pub(crate) fn would_create_cycle(source: &str, target: &str, edges: &[FlowEdge]) -> bool {
    let mut adjacency: HashMap<&str, Vec<&str>> = HashMap::new();
    for edge in edges {
        adjacency
            .entry(edge.source.as_str())
            .or_default()
            .push(edge.target.as_str());
    }
    adjacency.entry(source).or_default().push(target);
    let mut visited = HashSet::new();
    let mut stack = HashSet::new();
    dfs(target, &adjacency, &mut visited, &mut stack)
}

fn dfs<'a>(
    node: &'a str,
    adjacency: &HashMap<&'a str, Vec<&'a str>>,
    visited: &mut HashSet<&'a str>,
    stack: &mut HashSet<&'a str>,
) -> bool {
    if stack.contains(node) {
        return true;
    }
    if !visited.insert(node) {
        return false;
    }
    stack.insert(node);
    for next in adjacency.get(node).into_iter().flatten() {
        if dfs(next, adjacency, visited, stack) {
            return true;
        }
    }
    stack.remove(node);
    false
}

/// 连一条边（同 id 的旧边被替换）；返回边 id。
pub(crate) fn connect(
    nodes: &[FlowNode],
    edges: &mut Vec<FlowEdge>,
    ends: &EdgeEnds,
) -> OpResult<String> {
    let output = find_port(nodes, ends.source, ends.source_port, true);
    let input = find_port(nodes, ends.target, ends.target_port, false);
    if ends.source.is_empty()
        || ends.target.is_empty()
        || !can_connect(output.as_ref(), input.as_ref())
    {
        return Err(messages::port_incompatible());
    }
    if would_create_cycle(ends.source, ends.target, edges) {
        return Err(messages::cycle());
    }
    let data_type = output
        .as_ref()
        .map_or(flow::DATA_TYPE_ANY, |port| port.data_type.as_str());
    let edge = FlowEdge::fresh(
        ends.source,
        ends.source_port,
        ends.target,
        ends.target_port,
        data_type,
    );
    let id = edge.id.clone();
    edges.retain(|item| item.id != id);
    edges.push(edge);
    Ok(id)
}

/// 断开一条边：按 `sourceHandle` / `targetHandle` 精确匹配，一条都没断开时报错。
pub(crate) fn disconnect(edges: &mut Vec<FlowEdge>, ends: &EdgeEnds) -> OpResult<()> {
    let before = edges.len();
    edges.retain(|edge| {
        !(edge.source == ends.source
            && edge.source_handle.as_deref() == Some(ends.source_port)
            && edge.target == ends.target
            && edge.target_handle.as_deref() == Some(ends.target_port))
    });
    if edges.len() == before {
        return Err(messages::edge_not_found());
    }
    Ok(())
}
