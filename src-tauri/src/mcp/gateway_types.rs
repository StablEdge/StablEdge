//! `/secure/mcp/*` 网关 DTO（snake_case，只给 sidecar，不导出 specta）。
//!
//! 请求一律**不用** `deny_unknown_fields`：sidecar 会多带审计用字段（`request_id`、
//! `unattended_profile`、`allowlist_match` 等），宿主收下但判定只看自己的规则。

pub use super::client::progress::ProgressUpdate;
use super::types::McpServerStatus;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Default, Deserialize)]
pub struct IndexRequest {
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct IndexServer {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Serialize)]
pub struct IndexResponse {
    pub servers: Vec<IndexServer>,
    /// 目录版本号（[`super::events::catalog_version`]），在读目录**之前**取；sidecar 比对它让索引缓存失效。
    /// 目录组装（[`super::catalog::Catalog::index`]）不知道版本号，由路由填上；旧宿主没有这个字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_version: Option<u64>,
    /// 在目录里（已启用、已信任）却没进 `servers` 的服务器及其运行态；空时省略，旧宿主没有这个字段。
    /// 目录组装不知道运行态，由服务填上（[`super::catalog::Catalog::unavailable`]）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unavailable: Vec<IndexUnavailable>,
}

/// 没进索引的服务器：sidecar 安装后等可用时据此提前结束（故障 / 配置无效 / 未信任），中间态继续等。
#[derive(Debug, Serialize)]
pub struct IndexUnavailable {
    pub name: String,
    pub state: McpServerStatus,
    /// 最近一次启动失败的错误码与已脱敏说明；没失败过时省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SearchRequest {
    pub query: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub server: Option<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct GatewayAnnotations {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destructive: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idempotent: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_world: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct SearchItem {
    pub name: String,
    pub kind: &'static str,
    pub server: String,
    pub scope: String,
    pub summary: String,
    pub annotations: GatewayAnnotations,
    pub annotations_self_reported: bool,
    /// 服务器 `instructions`，只附在该服务器的第一条结果上（§12.5）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_note: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchResponse {
    pub items: Vec<SearchItem>,
}

#[derive(Debug, Deserialize)]
pub struct DescribeRequest {
    pub names: Vec<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct DescribedTool {
    pub name: String,
    pub server: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub description: String,
    pub input_schema: Value,
    pub annotations: GatewayAnnotations,
}

#[derive(Debug, Serialize)]
pub struct DescribeResponse {
    pub tools: Vec<DescribedTool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Unattended {
    pub mode: String,
    #[serde(default)]
    pub allowlist: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApprovalDecision {
    pub approval_id: String,
    pub decision: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CallRequest {
    pub call_id: String,
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
    pub thread_id: String,
    #[serde(default)]
    pub turn_id: Option<String>,
    #[serde(default)]
    pub unattended: Option<Unattended>,
    #[serde(default)]
    pub approval: Option<ApprovalDecision>,
    /// 每次重试都换新；宿主按 `call_id` 识别同一次调用，`request_id` 只进日志。
    #[serde(default)]
    pub request_id: Option<String>,
    /// sidecar 自报的无人值守档位；与 `unattended.mode` 不一致时以后者为准。
    #[serde(default)]
    pub unattended_profile: Option<String>,
    /// sidecar 自报的白名单命中级别（`tool` / `server`），只作审计。
    #[serde(default)]
    pub allowlist_match: Option<String>,
    /// 判任务约束用的 thread（sidecar 按 shell 同口径给出）；缺失时用 `thread_id`（Q136-C9 P2）。
    #[serde(default)]
    pub gate_thread_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentItem {
    Text {
        text: String,
    },
    Image {
        mime: String,
        data_base64: String,
    },
    ResourceLink {
        uri: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
}

#[derive(Debug, Serialize)]
pub struct ApprovalCard {
    pub approval_id: String,
    pub server: String,
    pub scope: String,
    pub tool: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub arguments: Value,
    pub annotations: GatewayAnnotations,
    pub annotations_self_reported: bool,
    /// 定义有变化时：`{previous, current}`。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_diff: Option<Value>,
    pub choices: Vec<&'static str>,
    pub requires_user_interaction: bool,
    /// open_world 工具的去向说明（stdio 服务器只能给「由服务器自行决定」的提示）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destination: Option<String>,
    /// 对话安全档关仍要问的原因（`policy_ask` / `server_requires` / `user_ask_rule`）；安全档开时不带。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask_reason: Option<&'static str>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CallResponse {
    Ok {
        is_error: bool,
        content: Vec<ContentItem>,
        #[serde(skip_serializing_if = "Option::is_none")]
        structured: Option<Value>,
        truncated: bool,
        /// 对话安全档为「不进行安全确认」，没弹卡直接放行（审计 `safety_off`）；只在 true 时携带。
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        safety_auto_allowed: bool,
        /// 由服务器级「始终允许」放行（审计 `server_rule`）；只在 true 时携带。
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        server_rule_allowed: bool,
    },
    /// 卡片远大于其他变体，装箱避免整个枚举变大；serde 对 `Box` 透明，JSON 形状不变。
    ApprovalRequired {
        approval: Box<ApprovalCard>,
    },
    Error {
        error_code: String,
        message: String,
    },
}

impl CallResponse {
    pub fn error(error: &super::codes::McpError) -> Self {
        Self::Error {
            error_code: error.code.to_owned(),
            message: error.message.clone(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct CancelRequest {
    pub call_id: String,
    #[serde(default)]
    pub request_id: Option<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CancelResponse {
    pub cancelled: bool,
}

/// `/secure/mcp/progress`：sidecar 在调用期间轮询；`after_seq` 是上次拿到的 `seq`（首次 0）。
#[derive(Debug, Deserialize)]
pub struct ProgressRequest {
    pub call_id: String,
    #[serde(default)]
    pub after_seq: u64,
}

#[derive(Debug, Serialize)]
pub struct ProgressResponse {
    /// 比 `after_seq` 新的最新一条；没有就省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<ProgressUpdate>,
    /// 调用仍在进行中（`false` 时 sidecar 停止轮询）。
    pub running: bool,
}

#[cfg(test)]
#[path = "gateway_types_contract_tests.rs"]
mod contract_tests;

#[cfg(test)]
#[path = "gateway_types_tests.rs"]
mod tests;
