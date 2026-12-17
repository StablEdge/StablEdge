//! 路由间共享的 wire-shape DTO。
//!
//! 字段顺序、`#[serde(skip_serializing_if = ...)]` 规则与 P7-5 之前完全一致；
//! 路由实现禁止重新定义同名结构（详见 [`super::build_router`] 拆分纪律）。

use serde::Serialize;

/// 通用 `{ success: bool }` 响应——`/health` 的标准 OK shape。
#[derive(Serialize)]
pub(crate) struct OpResult {
    pub success: bool,
}

impl OpResult {
    pub fn ok() -> Self {
        Self { success: true }
    }
}

/// `agent_output` 子段——sidecar 在 `/secure/file/write`
/// 检测到 conversations `out/` 路径时附带，
/// 供前端渲染输出产物卡片。
#[derive(Serialize)]
pub(crate) struct AgentOutputInfo {
    pub file_name: String,
    pub stored_path: String,
    pub file_size: u64,
}

/// `/secure/file/write` 的响应。
#[derive(Serialize)]
pub(crate) struct FileWriteResponse {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_output: Option<AgentOutputInfo>,
}
