//! 本地 MCP 的 Tauri 命令 DTO（camelCase，经 specta 导出）；网关 DTO（snake_case）在 [`super::gateway_types`]。

use super::constants::{
    IDLE_TIMEOUT_DEFAULT_MIN, OUTPUT_TOKEN_LIMIT_DEFAULT, STARTUP_TIMEOUT_DEFAULT_SEC,
    TOOL_TIMEOUT_DEFAULT_SEC,
};
use super::constants_text::{APPROVAL_ALWAYS, SCOPE_ACCOUNT, TIER_UNRESTRICTED, TRANSPORT_STDIO};
pub use super::types_credentials::{
    McpCredentialInput, McpCredentialKind, McpCredentialMeta, McpCredentialSource, McpSecretStatus,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;

fn default_scope() -> String {
    SCOPE_ACCOUNT.to_owned()
}
fn default_transport() -> String {
    TRANSPORT_STDIO.to_owned()
}
fn default_tier() -> String {
    TIER_UNRESTRICTED.to_owned()
}
fn default_approval() -> String {
    APPROVAL_ALWAYS.to_owned()
}
fn default_startup() -> u32 {
    STARTUP_TIMEOUT_DEFAULT_SEC
}
fn default_tool_timeout() -> u32 {
    TOOL_TIMEOUT_DEFAULT_SEC
}
fn default_idle() -> u32 {
    IDLE_TIMEOUT_DEFAULT_MIN
}
fn default_output_limit() -> u32 {
    OUTPUT_TOKEN_LIMIT_DEFAULT
}

/// 用户可编辑的服务器配置（§7.2）。值保留变量原文，启动时才插值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerDraft {
    pub name: String,
    #[serde(default = "default_scope")]
    pub scope: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default = "default_transport")]
    pub transport: String,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub env_file: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    /// 请求头：名明文，值只能是 `${secret:…}` 等引用（明文值导入时移入钥匙串）。
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// 远程：不使用系统代理（SE 扩展字段 `stabledge.noSystemProxy`）。
    #[serde(default)]
    pub no_system_proxy: bool,
    /// 远程：允许访问内网 / 私网地址（SE 扩展字段 `stabledge.allowPrivateNetwork`）。
    #[serde(default)]
    pub allow_private_network: bool,
    #[serde(default = "default_tier")]
    pub tier: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
    #[serde(default)]
    pub enabled_tools: Option<Vec<String>>,
    #[serde(default = "default_approval")]
    pub approval: String,
    #[serde(default)]
    pub trust_read_only_hint: bool,
    #[serde(default = "default_startup")]
    pub startup_timeout_sec: u32,
    #[serde(default = "default_tool_timeout")]
    pub tool_timeout_sec: u32,
    #[serde(default = "default_idle")]
    pub idle_timeout_min: u32,
    #[serde(default = "default_output_limit")]
    pub output_token_limit: u32,
    #[serde(default)]
    pub required: bool,
    /// 导入时不认识的字段，导出时原样写回。
    #[serde(default)]
    pub extra: serde_json::Map<String, serde_json::Value>,
    /// 凭据元数据（键为对外密钥键）：只是展示信息，不含值、不进启动指纹；为空时序列化成 `{}`（不加 `skip_serializing_if`：它会让 specta 生成必填字段）。
    #[serde(default)]
    pub credentials: BTreeMap<String, McpCredentialMeta>,
    #[serde(default)]
    pub client_cert: Option<super::types_credentials::McpClientCertRef>,
    /// 远程：声明该服务器走 OAuth 2.1 登录（SE 扩展字段 `stabledge.oauth`）。令牌只在宿主钥匙串里。
    #[serde(default)]
    pub oauth: Option<super::types_oauth::McpOAuthConfig>,
}

impl McpServerDraft {
    pub fn named(name: &str) -> Self {
        serde_json::from_value(serde_json::json!({ "name": name }))
            .expect("draft defaults are total")
    }
}

/// 落库的服务器记录。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerRecord {
    pub id: String,
    pub draft: McpServerDraft,
    pub enabled: bool,
    pub source: String,
    pub launch_fingerprint: Option<String>,
    pub protocol_hint: Option<String>,
    pub server_info: Option<McpServerInfo>,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
}

/// 连接时服务器自报的身份（discover / initialize）。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub name: Option<String>,
    pub version: Option<String>,
    pub title: Option<String>,
    pub instructions: Option<String>,
    pub protocol_version: Option<String>,
}

/// 汇总状态（§8.4 状态机 + 待信任 / 被策略禁用 / 配置错误）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum McpServerStatus {
    Disabled,
    Untrusted,
    PolicyBlocked,
    ConfigInvalid,
    Idle,
    Starting,
    Ready,
    Backoff,
    Faulted,
    /// 声明了 OAuth 的远程服务器：未登录、刷新被拒（`invalid_grant`）或刷新后仍 401，需要用户在
    /// MCP 页「登录 / 重新授权」。不自动重试、不自动弹浏览器。
    NeedsAuth,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSummary {
    pub id: String,
    pub name: String,
    pub scope: String,
    pub transport: String,
    pub tier: String,
    pub enabled: bool,
    pub status: McpServerStatus,
    /// 被策略拦截时命中的规则类型（`deny` / `allow` / `tier` / `remote` / `disabled`）。
    pub policy_rule: Option<String>,
    pub tool_count: u32,
    pub new_tool_count: u32,
    pub changed_tool_count: u32,
    pub description: Option<String>,
    pub protocol_hint: Option<String>,
    pub last_error: Option<McpErrorView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpErrorView {
    pub code: String,
    pub message: String,
}

/// 启用确认卡（§10.2）：完整命令不截断，环境变量只给名字。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpTrustCard {
    pub transport: String,
    pub tier: String,
    pub resolved_command: Option<String>,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env_names: Vec<String>,
    /// 远程：完整 URL（不截断）、请求头名（不含值）、代理与内网开关。
    pub url: Option<String>,
    pub header_names: Vec<String>,
    pub no_system_proxy: bool,
    pub allow_private_network: bool,
    pub dangers: Vec<McpDangerHit>,
    /// 固定警示文案的 i18n 键（不接受服务器内容插值）。
    pub warning_key: String,
    pub fingerprint: Option<String>,
    pub problems: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpDangerHit {
    pub kind: String,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerDetail {
    pub record: McpServerRecord,
    pub summary: McpServerSummary,
    pub trust_card: McpTrustCard,
    pub trusted_fingerprint: Option<String>,
    pub secrets: Vec<McpSecretStatus>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpImportItem {
    pub original_name: String,
    pub name: String,
    pub renamed: bool,
    pub conflict: bool,
    pub draft: McpServerDraft,
    /// 将移入钥匙串的变量名（值不回前端）。
    pub secret_keys: Vec<String>,
    pub warnings: Vec<String>,
    pub unsupported: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpImportPreview {
    pub items: Vec<McpImportItem>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum McpToolState {
    Accepted,
    New,
    Changed,
    Removed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpToolView {
    pub name: String,
    pub canonical_name: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub annotations: serde_json::Value,
    pub enabled: bool,
    pub state: McpToolState,
    /// `ask` / `always` / `paused` / `blocked`。
    pub approval_state: String,
    /// 已变更工具：旧定义与新定义（前端做 diff）。
    pub previous: Option<serde_json::Value>,
    pub current: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpRuleView {
    pub id: String,
    pub server_id: String,
    pub server_name: String,
    pub pattern: String,
    pub kind: String,
    pub paused: bool,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpLogEvent {
    pub at_ms: i64,
    pub kind: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpCallAudit {
    pub at_ms: i64,
    pub tool: String,
    pub duration_ms: i64,
    pub result_bytes: i64,
    pub approval: String,
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpLogs {
    pub stderr: Vec<String>,
    pub events: Vec<McpLogEvent>,
    pub recent_calls: Vec<McpCallAudit>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpTestResult {
    pub ok: bool,
    pub elapsed_ms: i64,
    pub protocol_version: Option<String>,
    pub tool_count: u32,
    pub server_info: Option<McpServerInfo>,
    pub error: Option<McpErrorView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatusPayload {
    pub server_id: String,
    pub name: String,
    pub status: McpServerStatus,
    pub last_error: Option<McpErrorView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpCatalogChangedPayload {
    pub server_id: String,
    pub new_tools: u32,
    pub changed_tools: u32,
    pub removed_tools: u32,
}

/// 只给 codegen 登记类型用：宿主发这个事件时不经这个结构体。
#[cfg(feature = "codegen")]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpPolicyChangedPayload {
    pub enabled: bool,
}
