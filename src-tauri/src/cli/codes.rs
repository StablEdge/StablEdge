//! 本地 CLI 错误码（前缀 `LOCAL_CLI_`，契约 `mcp-cli-结构.md` §2.3）。
//!
//! W4a 只有两个：条目不存在、检测或登记表读写失败。名字 / 环境变量名不合规走宿主通用的
//! `VALIDATION_FAILED`（[`SerializableError::validation`]），不另起码。

use crate::commands::error::SerializableError;
use crate::security::error::SecurityError;

/// 登记表里没有这个名字的 CLI。
pub const LOCAL_CLI_NOT_FOUND: &str = "LOCAL_CLI_NOT_FOUND";
/// 检测失败或登记表读写失败（宿主内部问题，前端可重试）。
pub const LOCAL_CLI_DETECT_FAILED: &str = "LOCAL_CLI_DETECT_FAILED";
/// Agent 安装 CLI（W4b）：校验不过、安装器找不到、安装失败或超时、同名 npx 冲突等。
pub const LOCAL_CLI_INSTALL_FAILED: &str = "LOCAL_CLI_INSTALL_FAILED";
/// 预览票据未知、已用过、过期或不属于本对话。
pub const LOCAL_CLI_INSTALL_TOKEN_EXPIRED: &str = "LOCAL_CLI_INSTALL_TOKEN_EXPIRED";
/// 无人值守运行不允许安装 CLI。
pub const LOCAL_CLI_INSTALL_UNATTENDED_DENIED: &str = "LOCAL_CLI_INSTALL_UNATTENDED_DENIED";
/// 用户在安装审批卡上拒绝（或超时）。
pub const LOCAL_CLI_INSTALL_DENIED: &str = "LOCAL_CLI_INSTALL_DENIED";
/// Q400：外部任务会话永久不能安装 CLI（preview 与 commit 两处都拒，不弹卡；执行封顶放开也不放行）。
pub const LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED: &str =
    "LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED";
/// 推荐目录（0.4.7 P2）：目录里没有这个 id，或它不是本机 CLI 条目（远程 MCP 走 MCP OAuth）。
pub const LOCAL_CLI_CATALOG_NOT_FOUND: &str = "LOCAL_CLI_CATALOG_NOT_FOUND";
/// 推荐目录：装好或已有的 CLI 版本不在目录条目的支持范围里（不启用）。
pub const LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED: &str = "LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED";
/// 推荐目录：登录流程起不来（未安装、已有登录在进行、设备码输出看不懂、终端打不开）。
pub const LOCAL_CLI_CATALOG_LOGIN_FAILED: &str = "LOCAL_CLI_CATALOG_LOGIN_FAILED";
/// 0.4.7 P3 §3.2：带本人身份的 CLI / 远程 MCP 在外部会话（IM 渠道 / 远程控制 / 外部任务，含查不清、缺会话）一律
/// 不可用：shell / terminal 网关按程序名拒、MCP 调用拒（不论执行封顶放没放开）。给模型：回本机对话使用。
pub const LOCAL_CLI_EXTERNAL_SESSION_DENIED: &str = "LOCAL_CLI_EXTERNAL_SESSION_DENIED";
/// 0.4.7 P3 §3.3：本机会话里命中带身份 CLI 的禁用子命令（含 Agent 自加 `--yes` / `-y`），宿主直接拒。
pub const LOCAL_CLI_SUBCOMMAND_DENIED: &str = "LOCAL_CLI_SUBCOMMAND_DENIED";
/// 当前会话模式不允许使用本地 CLI / MCP（CLI 与 MCP 共用）。只由 sidecar 产出，宿主登记以便五处对照。
#[allow(dead_code)]
pub const LOCAL_ABILITY_MODE_BLOCKED: &str = "LOCAL_ABILITY_MODE_BLOCKED";

/// 宿主内部错误：稳定码 + 已脱敏说明；输入不合规时 `code` 为 `None`（走通用校验码）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CliError {
    pub code: Option<&'static str>,
    pub message: String,
}

pub type CliResult<T> = Result<T, CliError>;

impl CliError {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
        }
    }

    /// 带稳定码的错误（安装流程用）。
    pub fn coded(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code: Some(code),
            message: message.into(),
        }
    }

    pub fn not_found(name: &str) -> Self {
        Self {
            code: Some(LOCAL_CLI_NOT_FOUND),
            message: format!("CLI `{name}` not found"),
        }
    }

    /// 存储层错误：原文只进日志，对外只给稳定码。
    pub fn storage(error: impl std::fmt::Display) -> Self {
        tracing::error!(error = %error, "local cli registry io failed");
        Self {
            code: Some(LOCAL_CLI_DETECT_FAILED),
            message: "CLI registry unavailable".to_owned(),
        }
    }

    pub fn to_serializable(&self) -> SerializableError {
        match self.code {
            None => SerializableError::validation(self.message.clone()),
            Some(LOCAL_CLI_DETECT_FAILED) => {
                SerializableError::retryable(LOCAL_CLI_DETECT_FAILED, self.message.clone())
            }
            Some(code) => SerializableError::new(code, self.message.clone()),
        }
    }

    pub fn to_security(&self) -> SecurityError {
        let code = self.code.unwrap_or_default();
        SecurityError::SandboxExecution(format!("{code}: {}", self.message))
    }
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code.unwrap_or_default(), self.message)
    }
}

impl std::error::Error for CliError {}

impl From<CliError> for SerializableError {
    fn from(error: CliError) -> Self {
        error.to_serializable()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_are_prefixed_and_mapped() {
        for code in [
            LOCAL_CLI_NOT_FOUND,
            LOCAL_CLI_DETECT_FAILED,
            LOCAL_CLI_INSTALL_FAILED,
            LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
            LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
            LOCAL_CLI_INSTALL_DENIED,
            LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED,
            LOCAL_CLI_CATALOG_NOT_FOUND,
            LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED,
            LOCAL_CLI_CATALOG_LOGIN_FAILED,
            LOCAL_CLI_EXTERNAL_SESSION_DENIED,
            LOCAL_CLI_SUBCOMMAND_DENIED,
        ] {
            assert!(code.starts_with("LOCAL_CLI_"), "{code}");
        }
        assert!(LOCAL_ABILITY_MODE_BLOCKED.starts_with("LOCAL_"));
        assert_eq!(
            CliError::not_found("gh").to_serializable().code,
            LOCAL_CLI_NOT_FOUND
        );
        assert!(CliError::storage("disk").to_serializable().retryable);
        assert_eq!(
            CliError::invalid("bad").to_serializable().code,
            SerializableError::validation("").code
        );
    }
}
