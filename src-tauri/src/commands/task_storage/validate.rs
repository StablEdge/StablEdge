//! 任务图校验（§4.6 单一实现点，由 `definitions::task_save` 调用）。
//!
//! 两层：
//!
//! - [`validate_graph_structure`]：所有保存都过——节点 id 唯一、边端点
//!   存在、start/end 存在、无环（首期不支持循环）、`{{id.port}}` 变量引用
//!   指向的节点存在；媒体节点 `outputDir` 非空且指向已存在目录；
//! - [`validate_unattended`]：仅 `enabled && schedule.is_some()`（定时
//!   任务）时追加——不得含 `human_review`；`agent` 节点必须声明
//!   unattended 权限档 + 工具白名单；`script` 节点必须声明 `scopeDir`；
//!   媒体生成节点仅允许手动任务。
//!
//! 端口类型匹配留给前端 Flow 域画布校验（设计 §4.6 条 4 注），Rust 侧
//! 只守结构性 / 无人值守红线。变量引用算结构性：引用的节点 id 不存在与
//! 「边引用不存在的节点」是同一类错——只是以前不查，删掉上游节点后残留的
//! 引用会一路落盘，直到运行到那个节点才抛「引用变量不可用」。

use std::collections::{HashMap, HashSet};

use super::types::{TaskGraph, TaskNode};
use super::var_refs::validate_variable_refs;

pub(super) fn validate_graph_structure(graph: &TaskGraph) -> Result<(), String> {
    validate_graph_scope(graph, false)
}

fn validate_graph_scope(graph: &TaskGraph, nested: bool) -> Result<(), String> {
    let specs =
        crate::node::registry().map_err(|error| format!("NodeSpec registry 不可用: {error}"))?;
    let mut ids = HashSet::new();
    for node in &graph.nodes {
        let node_type = node.node_type();
        let spec = specs
            .iter()
            .find(|spec| spec.r#type == node_type)
            .ok_or_else(|| format!("缺少 NodeSpec: {node_type}"))?;
        if !spec.containers.iter().any(|container| container == "task") {
            return Err(format!("节点 {node_type} 不允许用于 task"));
        }
        if !ids.insert(node.id()) {
            return Err(format!("节点 id 重复: {}", node.id()));
        }
        match node {
            TaskNode::ImageGen { id, config } => {
                validate_media_output_dir(id, "image_gen", &config.output_dir)?;
            }
            TaskNode::VideoGen { id, config } => {
                validate_media_output_dir(id, "video_gen", &config.output_dir)?;
            }
            _ => {}
        }
        if nested {
            match node {
                TaskNode::Iteration { id, .. } | TaskNode::Loop { id, .. } => {
                    return Err(format!("子图暂不支持嵌套循环容器: {}", id));
                }
                TaskNode::HumanReview { id, .. } => {
                    return Err(format!("循环子图不得含 human_review 节点: {}", id));
                }
                _ => {}
            }
        }
    }

    let has_start = graph
        .nodes
        .iter()
        .any(|n| matches!(n, TaskNode::Start { .. }));
    let has_end = graph
        .nodes
        .iter()
        .any(|n| matches!(n, TaskNode::End { .. }));
    if !has_start {
        return Err("图缺少 start 节点".to_string());
    }
    if !has_end {
        return Err("图缺少 end 节点".to_string());
    }

    for edge in &graph.edges {
        if !ids.contains(edge.from.as_str()) {
            return Err(format!("边引用不存在的节点: {}", edge.from));
        }
        if !ids.contains(edge.to.as_str()) {
            return Err(format!("边引用不存在的节点: {}", edge.to));
        }
    }

    if has_cycle(graph) {
        return Err("图含环；循环必须使用 iteration / loop 容器".to_string());
    }
    validate_variable_refs(graph, &ids)?;
    for node in &graph.nodes {
        match node {
            TaskNode::Iteration { config, .. } => validate_graph_scope(&config.subgraph, true)?,
            TaskNode::Loop { config, .. } => validate_graph_scope(&config.subgraph, true)?,
            _ => {}
        }
    }
    Ok(())
}

fn validate_media_output_dir(id: &str, node_type: &str, output_dir: &str) -> Result<(), String> {
    let output_dir = output_dir.trim();
    if output_dir.is_empty() {
        return Err(format!("{node_type} 节点 {id} 的 outputDir 不能为空"));
    }
    if !std::path::Path::new(output_dir).is_dir() {
        return Err(format!(
            "{node_type} 节点 {id} 的 outputDir 必须是已存在目录"
        ));
    }
    Ok(())
}

/// Kahn 拓扑排序探环：消不完所有节点即有环。
fn has_cycle(graph: &TaskGraph) -> bool {
    let mut indegree: HashMap<&str, usize> = graph.nodes.iter().map(|n| (n.id(), 0)).collect();
    let mut adjacency: HashMap<&str, Vec<&str>> = HashMap::new();
    for edge in &graph.edges {
        adjacency
            .entry(edge.from.as_str())
            .or_default()
            .push(edge.to.as_str());
        if let Some(d) = indegree.get_mut(edge.to.as_str()) {
            *d += 1;
        }
    }
    let mut queue: Vec<&str> = indegree
        .iter()
        .filter(|(_, d)| **d == 0)
        .map(|(id, _)| *id)
        .collect();
    let mut visited = 0usize;
    while let Some(id) = queue.pop() {
        visited += 1;
        for next in adjacency.get(id).into_iter().flatten() {
            if let Some(d) = indegree.get_mut(next) {
                *d -= 1;
                if *d == 0 {
                    queue.push(next);
                }
            }
        }
    }
    visited != graph.nodes.len()
}

pub(crate) fn validate_unattended(graph: &TaskGraph) -> Result<(), String> {
    for node in &graph.nodes {
        match node {
            TaskNode::HumanReview { id, .. } => {
                return Err(format!(
                    "定时任务不得含需要人工介入的节点（human_review: {}）",
                    id
                ));
            }
            TaskNode::Llm { id, config } => {
                require_selected_model(id, "llm", Some(&config.model))?;
            }
            TaskNode::Agent { id, config } => {
                require_selected_model(id, "agent", config.model_key.as_deref())?;
                if config
                    .unattended_profile
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or("")
                    .is_empty()
                {
                    return Err(format!("agent 节点 {} 缺少 unattended 权限档", id));
                }
                if config.allowed_tools.is_empty() {
                    return Err(format!("agent 节点 {} 缺少工具白名单", id));
                }
            }
            TaskNode::Script { id, config }
                if config
                    .scope_dir
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or("")
                    .is_empty() =>
            {
                return Err(format!("script 节点 {} 缺少 scopeDir", id));
            }
            TaskNode::Script { .. } => {}
            TaskNode::ImageGen { id, .. } => {
                return Err(format!("定时任务不得含媒体生成节点（image_gen: {}）", id));
            }
            TaskNode::VideoGen { id, .. } => {
                return Err(format!("定时任务不得含媒体生成节点（video_gen: {}）", id));
            }
            TaskNode::Iteration { config, .. } => validate_unattended(&config.subgraph)?,
            TaskNode::Loop { config, .. } => validate_unattended(&config.subgraph)?,
            _ => {}
        }
    }
    Ok(())
}

fn require_selected_model(
    id: &str,
    node_type: &str,
    model_key: Option<&str>,
) -> Result<(), String> {
    let selected = model_key.map(str::trim).unwrap_or_default();
    if selected.is_empty() || selected.eq_ignore_ascii_case("auto") {
        return Err(format!(
            "{node_type} 节点 {id} 必须显式选择真实模型，不能使用空值或 auto"
        ));
    }
    Ok(())
}
