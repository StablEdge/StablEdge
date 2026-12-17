//! ACP v1 的消息类型（手写子集，依据 schema v1.35.0 稳定版 `schema/v1/schema.json`；不引
//! `agent-client-protocol-schema`，对齐稿 v1.1 §0）。只写我方用到的字段；收进来的类型对没写的字段
//! 一律忽略（serde 默认），发出去的类型只写规范里有的字段，自家扩展只放 `_meta`（`com.stabledge/*`）。
//!
//! 字段名按规范的 camelCase（`rename_all`），枚举值按 snake_case；判别字段：内容块 `type`、
//! `session/update` 的 `sessionUpdate`、工具内容 `type`、权限结果 `outcome`。

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// 我方说的 ACP 主版本。
pub const PROTOCOL_VERSION: u16 = 1;

// ---------- 收进来的（Client → Agent） ----------

/// `protocolVersion` 不读：我方只会 v1，一律回 [`PROTOCOL_VERSION`]，由 IDE 决定要不要继续。
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeRequest {
    #[serde(default)]
    pub client_capabilities: ClientCapabilities,
}

/// 只读我方用得到的几项；`fs` / `terminal` 第一版不用（§2.3），不解析。
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClientCapabilities {
    #[serde(default)]
    pub auth: AuthCapabilities,
    /// `form` / `url` 各自是非 null 对象才算支持（`elicitation: {}` 不算）。
    #[serde(default)]
    pub elicitation: Option<ElicitationCapabilities>,
    #[serde(default)]
    pub session: Option<ClientSessionCapabilities>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct AuthCapabilities {
    #[serde(default)]
    pub terminal: bool,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ElicitationCapabilities {
    #[serde(default)]
    pub form: Option<Value>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct ClientSessionCapabilities {
    #[serde(default)]
    pub notices: Option<Value>,
}

impl ClientCapabilities {
    /// 能不能发 `elicitation/create`（form 模式）。
    pub fn elicitation_form(&self) -> bool {
        self.elicitation
            .as_ref()
            .and_then(|caps| caps.form.as_ref())
            .is_some_and(Value::is_object)
    }

    /// 能不能发 `sessionUpdate: "notice"`。
    pub fn notices(&self) -> bool {
        self.session
            .as_ref()
            .and_then(|caps| caps.notices.as_ref())
            .is_some_and(Value::is_object)
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticateRequest {
    pub method_id: String,
}

/// `session/new`；`mcpServers` 必填但第一版不接（§2.3），只看是不是空。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewSessionRequest {
    pub cwd: String,
    pub mcp_servers: Vec<Value>,
}

/// `session/load` / `session/resume`（resume 的 `mcpServers` 可选）。`cwd` 不读：对话已经归在建它时的
/// 项目里，审批范围按宿主记下的算。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LoadSessionRequest {
    pub session_id: String,
    #[serde(default)]
    pub mcp_servers: Vec<Value>,
}

/// `session/close`、`session/cancel`。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionRef {
    pub session_id: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListSessionsRequest {
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetModeRequest {
    pub session_id: String,
    pub mode_id: String,
}

/// `session/set_config_option`：我方只有 select 类，`value` 必须是字符串（boolean 类回参数错误）。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetConfigOptionRequest {
    pub session_id: String,
    pub config_id: String,
    pub value: Value,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PromptRequest {
    pub session_id: String,
    pub prompt: Vec<ContentBlock>,
}

/// 内容块。`audio` 我方不声明，收到按不支持处理。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text {
        text: String,
    },
    #[serde(rename_all = "camelCase")]
    Image {
        data: String,
        mime_type: String,
    },
    /// 只用 `uri`（`name` / `title` 不进正文）。
    ResourceLink {
        uri: String,
    },
    Resource {
        resource: EmbeddedResource,
    },
    #[serde(other)]
    Unsupported,
}

/// `resource` 内容块的正文：有 `text` 的是文本，其余（`blob`）是二进制，只写出处（untagged，按顺序试）。
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum EmbeddedResource {
    Text { uri: String, text: String },
    Blob { uri: String },
}

/// `$/cancel_request`（双向：IDE 取消它的请求，我方收回挂着的反向请求）。
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CancelRequest {
    pub request_id: Value,
}

/// `session/request_permission` 的应答。
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct PermissionResponse {
    pub outcome: PermissionOutcome,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum PermissionOutcome {
    Cancelled,
    #[serde(rename_all = "camelCase")]
    Selected {
        option_id: String,
    },
}

/// `elicitation/create` 的应答；`content` 只在 `accept` 时有意义。
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct ElicitationResponse {
    pub action: String,
    #[serde(default)]
    pub content: Option<Map<String, Value>>,
}

/// 用户在表单里接受了。
pub const ELICITATION_ACCEPT: &str = "accept";

// ---------- 发出去的（Agent → Client） ----------

/// 只有 `_meta` 的空对象（能力位里 `list: {}` 这一类）。
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Empty {}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InitializeResponse {
    pub protocol_version: u16,
    pub agent_capabilities: AgentCapabilities,
    pub auth_methods: Vec<AuthMethod>,
    pub agent_info: Implementation,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCapabilities {
    pub load_session: bool,
    pub prompt_capabilities: PromptCapabilities,
    pub session_capabilities: SessionCapabilities,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PromptCapabilities {
    pub image: bool,
    pub audio: bool,
    pub embedded_context: bool,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct SessionCapabilities {
    pub list: Empty,
    pub resume: Empty,
    pub close: Empty,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Implementation {
    pub name: String,
    pub title: String,
    pub version: String,
    #[serde(rename = "_meta", skip_serializing_if = "Option::is_none")]
    pub meta: Option<Map<String, Value>>,
}

/// 登录方式：agent 类不带 `type`；terminal 类 `type: "terminal"` 加 `args`。
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct AuthMethod {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionSetup {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub modes: SessionModeState,
    pub config_options: Vec<ConfigOption>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionModeState {
    pub current_mode_id: String,
    pub available_modes: Vec<SessionMode>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct SessionMode {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// 我方的配置项都是 select 类。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOption {
    pub id: String,
    pub name: String,
    pub category: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub current_value: String,
    pub options: Vec<SelectOption>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct SelectOption {
    pub value: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigOptionsResponse {
    pub config_options: Vec<ConfigOption>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListSessionsResponse {
    pub sessions: Vec<SessionInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    EndTurn,
    MaxTokens,
    Cancelled,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PromptResponse {
    pub stop_reason: StopReason,
}

/// `session/update` 的参数。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionNotification {
    pub session_id: String,
    pub update: SessionUpdate,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(
    tag = "sessionUpdate",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SessionUpdate {
    UserMessageChunk { content: TextContent },
    AgentMessageChunk { content: TextContent },
    AgentThoughtChunk { content: TextContent },
    ToolCall(ToolCallUpdate),
    ToolCallUpdate(ToolCallUpdate),
    Plan { entries: Vec<PlanEntry> },
    CurrentModeUpdate { current_mode_id: String },
    ConfigOptionUpdate { config_options: Vec<ConfigOption> },
    Notice { severity: String, title: String },
}

/// 我方只发文本内容块。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TextContent {
    Text { text: String },
}

impl TextContent {
    pub fn of(text: impl Into<String>) -> Self {
        Self::Text { text: text.into() }
    }
}

/// `tool_call`（`title` 必填）与 `tool_call_update`（只有 `toolCallId` 必填）共用：没有的字段不写。
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallUpdate {
    pub tool_call_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<ToolKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<ToolStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<Vec<ToolCallContent>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_input: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_output: Option<Value>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
/// 我方工具用到的几种（规范还有 `delete` / `move`，我方没有对应的工具）。
pub enum ToolKind {
    Read,
    Edit,
    Search,
    Execute,
    Think,
    Fetch,
    Other,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolCallContent {
    Content { content: TextContent },
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PlanEntry {
    pub content: String,
    pub priority: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RequestPermission {
    pub session_id: String,
    pub tool_call: ToolCallUpdate,
    pub options: Vec<PermissionOption>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: PermissionKind,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    AllowOnce,
    AllowAlways,
    RejectOnce,
}

/// `elicitation/create`（form 模式，会话作用域）。
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Elicitation {
    pub session_id: String,
    pub mode: String,
    pub message: String,
    pub requested_schema: Value,
}

#[cfg(test)]
#[path = "schema_tests.rs"]
mod tests;
