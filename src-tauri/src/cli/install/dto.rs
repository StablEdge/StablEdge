//! `/secure/cli/install/{preview,commit}` 的请求 / 响应（W4b，与 W3 MCP 安装同一套外层约定）。
//!
//! - 请求一律 `Deserialize`，必填字段不给默认值；多带的字段忽略（宽进）。
//! - `unattended` 与 `/secure/mcp/call` 同形；只要带了，宿主兜底拒绝。
//! - 响应外层：HTTP 200 + `status`（`ok` / `error`）；鉴权失败仍走 4xx，不进这里。
//! - 与 MCP 不同：`approval.approval_id` 可选（只进日志），`decision` 复用 [`InstallDecision`]。

use super::super::codes::{CliError, LOCAL_CLI_INSTALL_FAILED};
use crate::mcp::gateway_types::Unattended;
pub use crate::mcp::install::dto::InstallDecision;
use serde::{Deserialize, Serialize};

/// 安装器来源（审批卡上的 source；npx 模式也显示为 `npm`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallSource {
    Winget,
    Npm,
    Pip,
    /// 系统包管理器（以管理员身份安装系统软件包）。
    System,
}

/// npm 来源的两种方式：全局安装，或登记成按需下载的 npx 条目（不执行安装）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NpmMode {
    Global,
    Npx,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CliInstallPreviewRequest {
    pub thread_id: String,
    /// 登记表里的名字（同 `cli_add` 的命名规则）。
    pub name: String,
    pub source: InstallSource,
    pub package: String,
    /// 只对 npm 有意义，省略按 `global`；其他来源带了即拒绝。
    #[serde(default)]
    pub npm_mode: Option<NpmMode>,
    #[serde(default)]
    pub unattended: Option<Unattended>,
    /// 来源判定用的会话（同 commit 的 `gate_thread_id`）；缺省用 `thread_id`（Q400）。
    #[serde(default)]
    pub gate_thread_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CliInstallApproval {
    #[serde(default)]
    pub approval_id: Option<String>,
    pub decision: InstallDecision,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CliInstallCommitRequest {
    pub thread_id: String,
    pub preview_token: String,
    pub approval: CliInstallApproval,
    #[serde(default)]
    pub unattended: Option<Unattended>,
    /// sidecar 当前 turn（宿主审批核验用；缺省时按「读不到本轮」要求审批）。
    #[serde(default)]
    pub turn_id: Option<String>,
    /// 执行封顶判定用的会话（`fs_scope_thread_id()`，子代理为子代理作用域）；缺省用 `thread_id`。
    #[serde(default)]
    pub gate_thread_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CliInstallPreviewResponse {
    Ok {
        preview_token: String,
        /// 要执行的程序（绝对路径）与参数：审批卡逐字显示。
        command: String,
        args: Vec<String>,
        source: InstallSource,
        risk: Vec<String>,
    },
    Error {
        error_code: String,
        message: String,
    },
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CliInstallCommitResponse {
    Ok {
        /// npx 模式不执行安装，为 false。
        installed: bool,
        version: Option<String>,
        /// 装好后没在 PATH 里找到时为 null（重启应用后在能力页重新检测）。
        path: Option<String>,
        #[serde(skip_serializing_if = "is_false")]
        npx: bool,
    },
    Error {
        error_code: String,
        message: String,
        /// 安装被中断（超时回收进程）：可能留下没装完的文件。
        #[serde(skip_serializing_if = "is_false")]
        partial_install_hint: bool,
    },
}

/// 宿主错误 → 稳定码；输入不合规（无码）一律记成安装失败。
fn code_of(error: &CliError) -> String {
    error.code.unwrap_or(LOCAL_CLI_INSTALL_FAILED).to_owned()
}

impl From<CliError> for CliInstallPreviewResponse {
    fn from(error: CliError) -> Self {
        Self::Error {
            error_code: code_of(&error),
            message: error.message,
        }
    }
}

impl CliInstallCommitResponse {
    pub fn failed(error: CliError, partial_install_hint: bool) -> Self {
        Self::Error {
            error_code: code_of(&error),
            message: error.message,
            partial_install_hint,
        }
    }
}

impl From<CliError> for CliInstallCommitResponse {
    fn from(error: CliError) -> Self {
        Self::failed(error, false)
    }
}
