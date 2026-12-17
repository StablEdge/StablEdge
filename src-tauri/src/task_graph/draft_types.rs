//! 草稿的形状：会话里 `task_draft` 段的 `metadata.taskDraft`（前端 `ChatTaskDraft`）。
//!
//! 节点 / 连线是 React Flow 的画布形状（图形版打开同一条对话要能直接渲染），这里只把改图要读写的
//! 字段写成具名字段，其余（`label`、`runStatus`、`deletable`…）经 `extra` 原样保留，往返不丢。

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::constants::flow;

const KEY_TYPE: &str = "type";
const KEY_DELETABLE: &str = "deletable";
const KEY_DATA_TYPE: &str = "dataType";
const KEY_IS_CYCLE_EDGE: &str = "isCycleEdge";

/// 连线 id（前端 `${source}:${sourcePort}->${target}:${targetPort}`）。
pub(crate) fn edge_id(source: &str, source_port: &str, target: &str, target_port: &str) -> String {
    format!("{source}:{source_port}->{target}:{target_port}")
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct FlowPosition {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FlowNodeData {
    pub node_type: String,
    #[serde(default)]
    pub config: Map<String, Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct FlowNode {
    pub id: String,
    #[serde(default)]
    pub position: FlowPosition,
    pub data: FlowNodeData,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FlowEdgeData {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_port: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_port: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FlowEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_handle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<FlowEdgeData>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl FlowNode {
    /// 新画布节点（`graphOpApplier` 加节点、`taskGraphToFlow` 还原同一形状）：运行态字段归零。
    pub fn fresh(
        id: String,
        node_type: &str,
        position: FlowPosition,
        config: Map<String, Value>,
    ) -> Self {
        let anchor = super::schema::node(node_type).is_some_and(|spec| spec.invariants.anchor);
        let mut extra = Map::new();
        extra.insert(KEY_TYPE.into(), Value::from(flow::NODE_KIND));
        extra.insert(KEY_DELETABLE.into(), Value::from(!anchor));
        let data_extra = serde_json::json!({
            "label": super::schema::node_label(node_type),
            "runStatus": flow::RUN_STATUS_IDLE,
            "progress": 0,
            "passCount": 0,
            "durationMs": null,
            "tokenCount": null,
            "inputData": {},
            "outputData": {},
            "outputAssets": [],
            "error": null,
        });
        Self {
            id,
            position,
            data: FlowNodeData {
                node_type: node_type.to_owned(),
                config,
                extra: data_extra.as_object().cloned().unwrap_or_default(),
            },
            extra,
        }
    }
}

impl FlowEdge {
    /// 新连线：id `源:口->目标:口`，`dataType` 取源端口类型。
    pub fn fresh(
        source: &str,
        source_port: &str,
        target: &str,
        target_port: &str,
        data_type: &str,
    ) -> Self {
        let mut extra = Map::new();
        extra.insert(KEY_TYPE.into(), Value::from(flow::EDGE_KIND));
        let mut data_extra = Map::new();
        data_extra.insert(KEY_DATA_TYPE.into(), Value::from(data_type));
        data_extra.insert(KEY_IS_CYCLE_EDGE.into(), Value::from(false));
        Self {
            id: edge_id(source, source_port, target, target_port),
            source: source.to_owned(),
            target: target.to_owned(),
            source_handle: Some(source_port.to_owned()),
            target_handle: Some(target_port.to_owned()),
            data: Some(FlowEdgeData {
                source_port: Some(source_port.to_owned()),
                target_port: Some(target_port.to_owned()),
                extra: data_extra,
            }),
            extra,
        }
    }

    /// 快照 / 匹配用的源端口：`sourceHandle ?? data.sourcePort ?? ""`。
    pub fn handle_from(&self) -> &str {
        self.source_handle
            .as_deref()
            .or_else(|| self.data.as_ref().and_then(|d| d.source_port.as_deref()))
            .unwrap_or_default()
    }

    pub fn handle_to(&self) -> &str {
        self.target_handle
            .as_deref()
            .or_else(|| self.data.as_ref().and_then(|d| d.target_port.as_deref()))
            .unwrap_or_default()
    }

    /// 存盘用的端口：`data.sourcePort ?? sourceHandle ?? 缺省`（`flowToTaskGraph`）。
    pub fn port_from(&self, fallback: &str) -> String {
        self.data
            .as_ref()
            .and_then(|d| d.source_port.clone())
            .or_else(|| self.source_handle.clone())
            .unwrap_or_else(|| fallback.to_owned())
    }

    pub fn port_to(&self, fallback: &str) -> String {
        self.data
            .as_ref()
            .and_then(|d| d.target_port.clone())
            .or_else(|| self.target_handle.clone())
            .unwrap_or_else(|| fallback.to_owned())
    }
}

/// 任务元信息表单（前端 `TaskMetaForm`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskMeta {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_schedule_kind")]
    pub schedule_kind: String,
    #[serde(default)]
    pub schedule_expr: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

fn default_schedule_kind() -> String {
    super::constants::schedule::NONE.to_owned()
}

fn default_enabled() -> bool {
    true
}

impl TaskMeta {
    pub fn blank(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            description: String::new(),
            schedule_kind: default_schedule_kind(),
            schedule_expr: String::new(),
            enabled: default_enabled(),
        }
    }
}

impl Default for TaskMeta {
    fn default() -> Self {
        Self::blank("")
    }
}

/// 一个任务的草稿。`saved_at = None` 表示从没存进任务中心；`dirty` 表示存过之后又改过。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatTaskDraft {
    pub task_id: String,
    #[serde(default)]
    pub created_at: String,
    /// 从任务中心载入的任务保留原工作区；对话里新建的为 `None`。
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub saved_at: Option<String>,
    #[serde(default)]
    pub dirty: bool,
    pub nodes: Vec<FlowNode>,
    #[serde(default)]
    pub edges: Vec<FlowEdge>,
    #[serde(default)]
    pub meta: TaskMeta,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
