//! 输入框「/」能力引用（插件 / MCP 服务 / MCP 工具 / CLI）的请求类型。
//!
//! 宿主只做透传：可用性校验与不可用原因由 sidecar 写进 foot 的 `requested_capabilities`，
//! 插件的点亮另走 `activated_plugin_ids`。取值与前端 `capability-mention/ref/constants.ts`、
//! sidecar `capability_contracts.py` 一致；改动时三端同步。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 能力引用的种类。新增种类时三端同步扩展；未知值反序列化失败，不静默丢弃。
#[derive(Clone, Copy, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityRefKind {
    /// 插件：`target` 是 plugin_id。
    Plugin,
    /// MCP 服务：`target` 是服务器名（`mcp__<server>__` 里的那段）。
    McpServer,
    /// MCP 工具：`target` 是完整工具名 `mcp__<server>__<tool>`。
    McpTool,
    /// CLI：`target` 是登记表里的名称。
    Cli,
}

/// 用户在输入框里用结构化 chip 点名的一项能力（只来自 chip，手打的 marker 不进这里）。
/// 即 `SendMessageRequest.explicit_capabilities` 的元素；宿主原样透传给 sidecar，为空时不下发。
#[derive(Clone, Debug, Deserialize, Serialize, Type, PartialEq, Eq)]
pub struct CapabilityRefRequest {
    pub kind: CapabilityRefKind,
    pub target: String,
}
