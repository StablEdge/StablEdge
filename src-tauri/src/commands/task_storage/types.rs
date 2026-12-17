//! task 域 wire shape DTO：`TaskDefinition` / 节点 discriminated union / `TaskRunRecord`。
//!
//! 与磁盘 JSON 双向对齐；camelCase 字段即持久化协议（改字段需 `schemaVersion` 递增）。
//! 节点 config 为 typed discriminated union，禁止 `Value` 黑盒（落地标准 §2.3）。
//! schema 真源：`docs/task/自动化任务中心设计.md` §5.2 / §5.3。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub use super::node_types::*;
pub use super::run_types::*;

/// definition / run 两类文件当前的 schema 版本（写侧恒写此值；读侧按
/// 版本分派解析——首期只有 v1）。
pub const TASK_SCHEMA_VERSION: u32 = 1;

// ── 任务定义 ──

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskDefinition {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// 定时任务开关；快速任务恒 `false` 且无 `schedule`。
    pub enabled: bool,
    /// `None` = 快速任务（仅手动触发）。
    pub schedule: Option<TaskSchedule>,
    /// 绑定 workspace uuid；`None` = projects_home。
    pub workspace: Option<String>,
    pub graph: TaskGraph,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskSchedule {
    pub kind: TaskScheduleKind,
    /// `interval`: 分钟数（十进制整数字符串）；`daily`: `HH:mm`。
    pub expr: String,
    /// IANA 时区名（如 `Asia/Shanghai`）。
    pub timezone: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum TaskScheduleKind {
    Interval,
    Daily,
}

// ── 图结构 ──

#[derive(Default, Serialize, Deserialize, Clone, specta::Type)]
pub struct TaskGraph {
    pub nodes: Vec<TaskNode>,
    pub edges: Vec<TaskEdge>,
    /// 画布坐标。老图没有此字段，前端按拓扑分层补齐；执行引擎忽略。
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub layout: HashMap<String, TaskNodeLayout>,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskEdge {
    pub from: String,
    pub from_port: String,
    pub to: String,
    pub to_port: String,
}

/// 任务图节点（discriminated union，`type` 判别）。
///
/// 任务节点闭集。未知 `type` 反序列化即失败——保存时即拒绝，不会落半懂
/// 不懂的图到磁盘。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TaskNode {
    Start {
        id: String,
        #[serde(default)]
        config: StartNodeConfig,
    },
    End {
        id: String,
        #[serde(default)]
        config: EmptyConfig,
    },
    TextInput {
        id: String,
        config: TextInputNodeConfig,
    },
    Llm {
        id: String,
        config: LlmNodeConfig,
    },
    Condition {
        id: String,
        config: ConditionNodeConfig,
    },
    HumanReview {
        id: String,
        config: HumanReviewNodeConfig,
    },
    Script {
        id: String,
        config: ScriptNodeConfig,
    },
    Agent {
        id: String,
        config: AgentNodeConfig,
    },
    Notify {
        id: String,
        config: NotifyNodeConfig,
    },
    Remote {
        id: String,
        config: RemoteNodeConfig,
    },
    ImageGen {
        id: String,
        config: ImageGenNodeConfig,
    },
    VideoGen {
        id: String,
        config: VideoGenNodeConfig,
    },
    Delay {
        id: String,
        config: DelayNodeConfig,
    },
    Code {
        id: String,
        config: CodeNodeConfig,
    },
    Template {
        id: String,
        config: TemplateNodeConfig,
    },
    VariableAggregator {
        id: String,
        config: VariableAggregatorNodeConfig,
    },
    HttpRequest {
        id: String,
        config: HttpRequestNodeConfig,
    },
    Iteration {
        id: String,
        config: IterationNodeConfig,
    },
    Loop {
        id: String,
        config: LoopNodeConfig,
    },
}

impl TaskNode {
    pub fn id(&self) -> &str {
        match self {
            TaskNode::Start { id, .. }
            | TaskNode::End { id, .. }
            | TaskNode::TextInput { id, .. }
            | TaskNode::Llm { id, .. }
            | TaskNode::Condition { id, .. }
            | TaskNode::HumanReview { id, .. }
            | TaskNode::Script { id, .. }
            | TaskNode::Agent { id, .. }
            | TaskNode::Notify { id, .. }
            | TaskNode::Remote { id, .. }
            | TaskNode::ImageGen { id, .. }
            | TaskNode::VideoGen { id, .. }
            | TaskNode::Delay { id, .. }
            | TaskNode::Code { id, .. }
            | TaskNode::Template { id, .. }
            | TaskNode::VariableAggregator { id, .. }
            | TaskNode::HttpRequest { id, .. }
            | TaskNode::Iteration { id, .. }
            | TaskNode::Loop { id, .. } => id,
        }
    }

    pub fn node_type(&self) -> &'static str {
        match self {
            TaskNode::Start { .. } => "start",
            TaskNode::End { .. } => "end",
            TaskNode::TextInput { .. } => "text_input",
            TaskNode::Llm { .. } => "llm",
            TaskNode::Condition { .. } => "condition",
            TaskNode::HumanReview { .. } => "human_review",
            TaskNode::Script { .. } => "script",
            TaskNode::Agent { .. } => "agent",
            TaskNode::Notify { .. } => "notify",
            TaskNode::Remote { .. } => "remote",
            TaskNode::ImageGen { .. } => "image_gen",
            TaskNode::VideoGen { .. } => "video_gen",
            TaskNode::Delay { .. } => "delay",
            TaskNode::Code { .. } => "code",
            TaskNode::Template { .. } => "template",
            TaskNode::VariableAggregator { .. } => "variable_aggregator",
            TaskNode::HttpRequest { .. } => "http_request",
            TaskNode::Iteration { .. } => "iteration",
            TaskNode::Loop { .. } => "loop",
        }
    }
}

/// start / end 等无配置节点的占位 config（接受 `{}`）。
#[derive(Serialize, Deserialize, Clone, Default, specta::Type)]
pub struct EmptyConfig {}

#[derive(Serialize, Deserialize, Clone, Default, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StartNodeConfig {
    #[serde(default)]
    pub fields: Vec<StartFieldDefinition>,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StartFieldDefinition {
    pub id: String,
    pub label: String,
    #[serde(rename = "type")]
    pub field_type: StartFieldType,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub default_value: StartFieldDefault,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub max_length: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Copy, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum StartFieldType {
    Text,
    Paragraph,
    Select,
    Number,
    Checkbox,
}

#[derive(Serialize, Deserialize, Clone, Default, specta::Type)]
#[serde(untagged)]
pub enum StartFieldDefault {
    Text(String),
    Number(f64),
    Boolean(bool),
    #[default]
    Null,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TextInputNodeConfig {
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub max_length: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LlmNodeConfig {
    /// 必须是显式真实模型 key；空值和历史 `auto` 在无人值守及运行态拒绝。
    pub model: String,
    pub prompt: String,
    #[serde(default)]
    pub system_prompt: String,
    #[serde(default)]
    pub output_format: Option<String>,
    #[serde(default)]
    pub temperature: Option<f64>,
    /// 深度思考档位（与对话页 `reasoning_effort` 同源）；空 = 不注入。
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    /// 深度思考开关：`auto` 交给模型默认（配了档位就按档位），`off` 强制关。
    ///
    /// 必须是节点自己的字段而不是读全局开关：任务是定时无人值守跑的，行为不能因为有人在
    /// 对话页顺手关了思考就变一个样。
    #[serde(default)]
    pub thinking: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConditionNodeConfig {
    #[serde(default)]
    pub logical_operator: ConditionLogicalOperator,
    #[serde(default)]
    pub conditions: Vec<ConditionClause>,
    #[serde(default)]
    pub max_passes: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Default, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ConditionLogicalOperator {
    #[default]
    And,
    Or,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConditionClause {
    #[serde(default)]
    pub left: String,
    pub operator: ConditionOperator,
    #[serde(default)]
    pub right: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ConditionOperator {
    Is,
    IsNot,
    Contains,
    NotContains,
    StartsWith,
    EndsWith,
    Empty,
    NotEmpty,
    Eq,
    Ne,
    Gt,
    Lt,
    Ge,
    Le,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct HumanReviewNodeConfig {
    #[serde(default)]
    pub instruction: String,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScriptNodeConfig {
    pub runtime: ScriptRuntime,
    /// 指向 `scripts/{node_id}.{py,js}` 的相对文件名（layout 登记）。
    pub script_file: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// 白名单键值（P3 执行时经 Security Gateway 校验）。
    #[serde(default)]
    pub env: HashMap<String, String>,
    /// 无人值守必填（§4.6 规则 3）；快速任务可暂缺由执行时兜底。
    #[serde(default)]
    pub scope_dir: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ScriptRuntime {
    Python,
    Node,
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentNodeConfig {
    pub prompt: String,
    /// 无人值守及运行态必填；空值和历史 `auto` 不会回退到模型列表首项。
    #[serde(default)]
    pub model_key: Option<String>,
    /// 无人值守工具白名单（§4.6 规则 2：定时任务必须非空）。
    #[serde(default)]
    pub allowed_tools: Vec<String>,
    /// §9.2 权限档（如 `workspace-write`；定时任务必填）。
    #[serde(default)]
    pub unattended_profile: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
    /// 深度思考档位（与对话页同源）；空 = 不注入。
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    /// 深度思考开关：`auto` 交给 sidecar 默认（配了档位就按档位），`off` 强制关。
    ///
    /// 与 [`LlmNodeConfig::thinking`] 同理：定时任务的行为不能随对话页的全局开关漂移。
    #[serde(default)]
    pub thinking: Option<String>,
}

// ── 索引行 ──

/// `tasks/index.json` 的行：任务摘要（详情在 `definition.json`）。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskIndexEntry {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub schedule: Option<TaskSchedule>,
    pub updated_at: String,
}

/// `runs/runs_index.json` 的行：运行摘要（详情在 `{run_id}.json`）。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TaskRunIndexEntry {
    pub run_id: String,
    pub task_id: String,
    pub trigger: TaskTrigger,
    pub status: TaskRunStatus,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub duration_ms: Option<u64>,
}
