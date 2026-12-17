//! `/secure/mcp/install/{preview,commit}` 的请求 / 响应（结构文档 §2.2 与「install 路由共用的约定」）。
//!
//! - 请求一律 `Deserialize`，必填字段不给默认值；多带的字段忽略（宽进）。
//! - `unattended` 与 `/secure/mcp/call` 同形；只要带了，宿主兜底拒绝。
//! - 响应外层：HTTP 200 + `status`（`ok` / `error`）；鉴权失败仍走 4xx，不进这里。
//! - `approval.decision` 只认 `once` / `deny`，其他值（如 `always`）反序列化即失败（axum 回 422）。

use super::super::codes::McpError;
use super::super::gateway_types::Unattended;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Deserialize)]
pub struct InstallPreviewRequest {
    pub thread_id: String,
    /// `mcpServers` 对象本体：`{ "<name>": { command, args, env, … } }`。
    pub mcp_servers: Map<String, Value>,
    #[serde(default)]
    pub unattended: Option<Unattended>,
}

/// 用户在安装审批卡上的选择；取值与 MCP 的 `CHOICE_ONCE` / `CHOICE_DENY` 一致（有测试守着）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallDecision {
    Once,
    Deny,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InstallApproval {
    pub approval_id: String,
    pub decision: InstallDecision,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InstallCommitRequest {
    pub thread_id: String,
    pub preview_token: String,
    pub approval: InstallApproval,
    #[serde(default)]
    pub unattended: Option<Unattended>,
    /// sidecar 声称的当前 turn；宿主审批核验用，与宿主 turn 表不符时不免确认。
    #[serde(default)]
    pub turn_id: Option<String>,
    /// 判会话来源用的会话（子代理为子代理作用域）；缺省用 `thread_id`。
    #[serde(default)]
    pub gate_thread_id: Option<String>,
}

/// 预览里的一台服务器：名字是宿主改名后的最终名；只给 env 变量名，不给值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PreviewServer {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env_names: Vec<String>,
    pub risk: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum InstallPreviewResponse {
    Ok {
        preview_token: String,
        servers: Vec<PreviewServer>,
    },
    Error {
        error_code: String,
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum InstallCommitResponse {
    Ok { written: Vec<String>, enabled: bool },
    Error { error_code: String, message: String },
}

impl From<McpError> for InstallPreviewResponse {
    fn from(error: McpError) -> Self {
        Self::Error {
            error_code: error.code.to_owned(),
            message: error.message,
        }
    }
}

impl From<McpError> for InstallCommitResponse {
    fn from(error: McpError) -> Self {
        Self::Error {
            error_code: error.code.to_owned(),
            message: error.message,
        }
    }
}
