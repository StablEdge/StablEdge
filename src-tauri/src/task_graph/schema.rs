//! 任务节点规格：编译期嵌入 `protocol/node-v1/task-builder-schemas.json`（由前端 NodeSpec 导出，
//! `scripts/gen-task-builder-schemas.mjs`），首次用到时解析一次。
//!
//! 改图要的都在这里：端口（含 start 的动态输出口）、配置字段（wireKey / persist / builderWritable /
//! 缺省值）、不变式、显示名文案键。文件坏了是构建问题，解析失败直接 panic（单测兜住）。

use std::sync::OnceLock;

use serde::Deserialize;
use serde_json::{Map, Value};

const SCHEMA_JSON: &str = include_str!("../../../protocol/node-v1/task-builder-schemas.json");

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortSpec {
    pub id: String,
    pub data_type: String,
    #[serde(default)]
    pub element_type: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FieldSpec {
    pub kind: String,
    pub wire_key: String,
    pub persist: bool,
    pub builder_writable: bool,
    pub nullable: bool,
    #[serde(default)]
    pub default: Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Invariants {
    #[serde(default)]
    pub anchor: bool,
    #[serde(default)]
    pub unique: bool,
    /// 动态输出口来自哪个配置字段（只有 start：`fields`）。
    #[serde(default)]
    pub dynamic_outputs_from: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawNode {
    #[serde(rename = "type")]
    node_type: String,
    label_key: Option<String>,
    inputs: Vec<PortSpec>,
    outputs: Vec<PortSpec>,
    config_fields: Map<String, Value>,
    #[serde(default)]
    invariants: Invariants,
}

/// 一种节点的规格。`fields` 保持导出文档里的字段顺序（缺省配置、换形都按这个顺序）。
#[derive(Debug, Clone)]
pub(crate) struct NodeSchema {
    pub node_type: String,
    pub label_key: Option<String>,
    pub inputs: Vec<PortSpec>,
    pub outputs: Vec<PortSpec>,
    pub fields: Vec<(String, FieldSpec)>,
    pub invariants: Invariants,
    /// 导出文档里这一项的原文（拼 `node_schemas` 上下文用）。
    pub raw: Value,
}

impl NodeSchema {
    /// 缺省配置（`buildNodeDefaultConfig`）。
    pub fn default_config(&self) -> Map<String, Value> {
        self.fields
            .iter()
            .map(|(key, field)| (key.clone(), field.default.clone()))
            .collect()
    }

    /// Task Builder 可写的配置键（`getBuilderWritableKeys`）。
    pub fn is_builder_writable(&self, key: &str) -> bool {
        self.fields
            .iter()
            .any(|(name, field)| name == key && field.builder_writable)
    }
}

#[derive(Debug)]
pub(crate) struct SchemaDoc {
    pub start_field_data_types: Map<String, Value>,
    pub nodes: Vec<NodeSchema>,
}

fn parse(text: &str) -> Result<SchemaDoc, serde_json::Error> {
    let root: Value = serde_json::from_str(text)?;
    let raw_nodes = root
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut nodes = Vec::with_capacity(raw_nodes.len());
    for raw in raw_nodes {
        let node: RawNode = serde_json::from_value(raw.clone())?;
        let mut fields = Vec::with_capacity(node.config_fields.len());
        for (key, value) in node.config_fields {
            fields.push((key, serde_json::from_value::<FieldSpec>(value)?));
        }
        nodes.push(NodeSchema {
            node_type: node.node_type,
            label_key: node.label_key,
            inputs: node.inputs,
            outputs: node.outputs,
            fields,
            invariants: node.invariants,
            raw,
        });
    }
    Ok(SchemaDoc {
        start_field_data_types: root
            .get("startFieldDataTypes")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
        nodes,
    })
}

/// 嵌入的规格文档（进程内只解析一次）。
pub(crate) fn doc() -> &'static SchemaDoc {
    static DOC: OnceLock<SchemaDoc> = OnceLock::new();
    DOC.get_or_init(|| parse(SCHEMA_JSON).expect("task-builder-schemas.json is valid"))
}

/// 某种节点的规格；不在闭集里为 `None`。
pub(crate) fn node(node_type: &str) -> Option<&'static NodeSchema> {
    doc().nodes.iter().find(|node| node.node_type == node_type)
}

/// 节点显示名（`taskNodeLabel`：有文案键按宿主语言渲染，没有就用类型名）。
pub(crate) fn node_label(node_type: &str) -> String {
    match node(node_type).and_then(|n| n.label_key.as_deref()) {
        Some(key) => super::messages::render(
            &format!("{}{key}", super::constants::text_keys::NAMESPACE_PREFIX),
            &[],
        ),
        None => node_type.to_owned(),
    }
}

#[cfg(test)]
#[path = "schema_tests.rs"]
mod tests;
