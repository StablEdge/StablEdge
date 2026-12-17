//! 扩展任务节点的类型化配置（叶子处理节点与循环容器）。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::types::{ConditionClause, ConditionLogicalOperator, TaskGraph};

/// 画布节点坐标。执行引擎忽略；缺省（老图）由前端按拓扑分层补齐。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
pub struct TaskNodeLayout {
    pub x: f64,
    pub y: f64,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NotifyNodeConfig {
    pub title: String,
    #[serde(default)]
    pub body: String,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNodeConfig {
    /// 渠道 provider slug（`lark` / `telegram` / `wechat` / …）。
    pub provider: String,
    pub account_id: String,
    pub peer_id: String,
    /// 正文模板；空则 runner 用上游 `input` 口文本。
    #[serde(default)]
    pub body: String,
}

/// 图片生成节点的持久化 wire 配置；当前仅建模，不接入生成 API。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ImageGenNodeConfig {
    pub output_dir: String,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub model_key: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
}

/// 视频生成节点的持久化 wire 配置；当前仅建模，不接入生成 API。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoGenNodeConfig {
    pub output_dir: String,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub model_key: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DelayNodeConfig {
    pub delay_secs: u32,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CodeNodeConfig {
    pub language: CodeLanguage,
    pub code: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum CodeLanguage {
    Javascript,
    Python,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TemplateNodeConfig {
    pub template: String,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VariableAggregatorNodeConfig {
    pub strategy: AggregatorStrategy,
    #[serde(default)]
    pub separator: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AggregatorStrategy {
    First,
    Join,
    List,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestNodeConfig {
    pub method: HttpMethod,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body_type: HttpBodyType,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
    #[serde(default)]
    pub retry_count: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "UPPERCASE")]
pub enum HttpMethod {
    Get,
    Post,
    Put,
    Patch,
    Delete,
    Head,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum HttpBodyType {
    None,
    Json,
    Form,
    Raw,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct IterationNodeConfig {
    pub items: String,
    pub max_iterations: u32,
    pub error_strategy: IterationErrorStrategy,
    pub subgraph: Box<TaskGraph>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum IterationErrorStrategy {
    Terminate,
    Continue,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LoopNodeConfig {
    #[serde(default)]
    pub logical_operator: ConditionLogicalOperator,
    #[serde(default)]
    pub break_conditions: Vec<ConditionClause>,
    pub max_loops: u32,
    pub subgraph: Box<TaskGraph>,
}
