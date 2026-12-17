//! 运行前预检：图里每个节点（含子图）在本宿主有没有执行器、模型是否显式选定。
//!
//! 预检不过的图不开跑：调度记 `NEEDS_GUI`（带第一个跑不了的节点），手动运行回 `TASK_ENGINE_*` 错误。
//! 媒体生成节点不在这里拦：和图形版一样整次运行以 `MEDIA_BACKEND_NOT_CONFIGURED` 失败（见 `run.rs`）。

use super::codes::{UnsupportedNode, TASK_ENGINE_MODEL_REQUIRED, TASK_ENGINE_NODE_UNSUPPORTED};
use super::registry::{executor_for, ExecFn};
use crate::commands::task_storage::types::{TaskDefinition, TaskGraph, TaskNode};

/// 历史上表示「自动选模型」的值；运行态一律视为没选（同 `validate.rs::require_selected_model`）。
const AUTO_MODEL: &str = "auto";

pub(crate) fn model_selected(model: &str) -> bool {
    let model = model.trim();
    !model.is_empty() && !model.eq_ignore_ascii_case(AUTO_MODEL)
}

/// 媒体生成节点（图形版整次运行前拦下，不需要执行器）。
pub(crate) fn is_media(node: &TaskNode) -> bool {
    matches!(node, TaskNode::ImageGen { .. } | TaskNode::VideoGen { .. })
}

/// 图里（含子图）有没有媒体生成节点。
pub(crate) fn graph_has_media(graph: &TaskGraph) -> bool {
    graph.nodes.iter().any(|node| {
        is_media(node)
            || match node {
                TaskNode::Iteration { config, .. } => graph_has_media(&config.subgraph),
                TaskNode::Loop { config, .. } => graph_has_media(&config.subgraph),
                _ => false,
            }
    })
}

/// 节点类型 → 执行器（正式路径是 [`executor_for`]；单测传一张缺项的表，覆盖「没有执行器」这条路）。
type Lookup = fn(&str) -> Option<ExecFn>;

fn unsupported(node: &TaskNode, reason_code: &'static str) -> UnsupportedNode {
    UnsupportedNode {
        node_id: node.id().to_string(),
        node_type: node.node_type().to_string(),
        reason_code,
    }
}

/// 先查模型再查执行器：没选模型是定义本身的问题（换哪个宿主都跑不了），调度据此记配置错误而不是
/// `NEEDS_GUI`。
fn check_node(node: &TaskNode, lookup: Lookup) -> Result<(), UnsupportedNode> {
    let model_ok = match node {
        TaskNode::Llm { config, .. } => model_selected(&config.model),
        TaskNode::Agent { config, .. } => config.model_key.as_deref().is_some_and(model_selected),
        _ => true,
    };
    if !model_ok {
        return Err(unsupported(node, TASK_ENGINE_MODEL_REQUIRED));
    }
    if !is_media(node) && lookup(node.node_type()).is_none() {
        return Err(unsupported(node, TASK_ENGINE_NODE_UNSUPPORTED));
    }
    match node {
        TaskNode::Iteration { config, .. } => check_graph(&config.subgraph, lookup),
        TaskNode::Loop { config, .. } => check_graph(&config.subgraph, lookup),
        _ => Ok(()),
    }
}

fn check_graph(graph: &TaskGraph, lookup: Lookup) -> Result<(), UnsupportedNode> {
    graph
        .nodes
        .iter()
        .try_for_each(|node| check_node(node, lookup))
}

/// 预检整张图；返回第一个跑不了的节点。
pub(crate) fn preflight(definition: &TaskDefinition) -> Result<(), UnsupportedNode> {
    check_graph(&definition.graph, executor_for)
}

#[cfg(test)]
#[path = "preflight_tests.rs"]
mod tests;
