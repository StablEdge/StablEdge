//! 改图失败时回给模型的文字。
//!
//! 逐字照抄图形版 `builder/graphOpApplier.ts` 抛出的错误文字（那边就没有走多语言：这些话只给
//! 任务搭建 Agent 看，不给人看），改一边要同改另一边。图形版经 `tTasks` 取的几条在
//! [`super::constants::text_keys`]，按宿主界面语言渲染。

use super::codes::{
    OpError, TASK_GRAPH_OP_CYCLE, TASK_GRAPH_OP_INVALID, TASK_GRAPH_OP_INVARIANT,
    TASK_GRAPH_OP_NODE_NOT_FOUND, TASK_GRAPH_OP_PORT_INCOMPATIBLE, TASK_GRAPH_OP_UNKNOWN,
};

pub(crate) fn unknown_node_type(node_type: &str) -> OpError {
    OpError::new(
        TASK_GRAPH_OP_UNKNOWN,
        format!("未知任务节点类型：{node_type}"),
    )
}

pub(crate) fn unknown_config_keys(node_type: &str, keys: &[String]) -> OpError {
    OpError::new(
        TASK_GRAPH_OP_INVALID,
        format!("节点 {node_type} 包含未知配置字段：{}", keys.join(", ")),
    )
}

pub(crate) fn subgraph_shape() -> OpError {
    OpError::new(
        TASK_GRAPH_OP_INVALID,
        "subgraph 必须包含 nodes 与 edges 数组",
    )
}

pub(crate) fn subgraph_anchors() -> OpError {
    OpError::new(TASK_GRAPH_OP_INVALID, "subgraph 必须包含 start / end")
}

pub(crate) fn subgraph_forbidden(node_type: &str) -> OpError {
    OpError::new(
        TASK_GRAPH_OP_INVALID,
        format!("subgraph 暂不支持 {node_type} 节点"),
    )
}

pub(crate) fn unique_node(node_type: &str) -> OpError {
    OpError::new(
        TASK_GRAPH_OP_INVARIANT,
        format!("{node_type} 节点只能存在一个"),
    )
}

pub(crate) fn port_incompatible() -> OpError {
    OpError::new(
        TASK_GRAPH_OP_PORT_INCOMPATIBLE,
        "节点或端口不存在，或端口类型不兼容",
    )
}

pub(crate) fn cycle() -> OpError {
    OpError::new(TASK_GRAPH_OP_CYCLE, "连接会形成环，任务图首期仅支持无环图")
}

pub(crate) fn node_not_found(node_id: &str) -> OpError {
    OpError::new(
        TASK_GRAPH_OP_NODE_NOT_FOUND,
        format!("节点不存在：{node_id}"),
    )
}

pub(crate) fn anchor_removal() -> OpError {
    OpError::new(TASK_GRAPH_OP_INVARIANT, "start / end 结构锚点不可删除")
}

pub(crate) fn edge_not_found() -> OpError {
    OpError::new(TASK_GRAPH_OP_NODE_NOT_FOUND, "未找到指定连接")
}

pub(crate) fn schedule_kind() -> OpError {
    OpError::new(
        TASK_GRAPH_OP_INVALID,
        "schedule.kind 必须是 none、interval 或 daily",
    )
}

pub(crate) fn unknown_operation(operation: &str) -> OpError {
    OpError::new(
        TASK_GRAPH_OP_UNKNOWN,
        format!("不支持的 Task Builder 操作：{operation}"),
    )
}

/// 按宿主界面语言渲染一条 `tasks:` 文案（图形版 `tTasks` 的对应物）。
pub(crate) fn render(key: &str, params: &[(&str, &str)]) -> String {
    crate::tui_bridge::render_text(key, params)
}

/// 带码的、按宿主语言渲染的错误。
pub(crate) fn localized(code: &str, key: &str) -> OpError {
    OpError::new(code, render(key, &[]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texts_match_the_gui_applier_verbatim() {
        assert_eq!(
            unknown_config_keys("llm", &["a".into(), "b".into()]).message,
            "节点 llm 包含未知配置字段：a, b"
        );
        assert_eq!(
            unknown_operation("x").message,
            "不支持的 Task Builder 操作：x"
        );
        assert_eq!(node_not_found("n1").code, TASK_GRAPH_OP_NODE_NOT_FOUND);
    }
}
