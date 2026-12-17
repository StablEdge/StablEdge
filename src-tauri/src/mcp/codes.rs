//! 本地 MCP 错误码（设计 §14.1，前缀 `LOCAL_MCP_`，与 DAB 托管 MCP 的 `MCP_*` 区分）。
//!
//! 宿主内部统一用 [`McpError`] 传递；命令出口转 [`SerializableError`]，网关出口转
//! `{status:"error", error_code, message}` 或 [`SecurityError`]。

use crate::commands::error::SerializableError;
use crate::security::error::SecurityError;

pub const LOCAL_MCP_DISABLED: &str = "LOCAL_MCP_DISABLED";
pub const LOCAL_MCP_POLICY_BLOCKED: &str = "LOCAL_MCP_POLICY_BLOCKED";
pub const LOCAL_MCP_SERVER_NOT_FOUND: &str = "LOCAL_MCP_SERVER_NOT_FOUND";
pub const LOCAL_MCP_TOOL_NOT_FOUND: &str = "LOCAL_MCP_TOOL_NOT_FOUND";
pub const LOCAL_MCP_UNTRUSTED: &str = "LOCAL_MCP_UNTRUSTED";
pub const LOCAL_MCP_CONFIG_INVALID: &str = "LOCAL_MCP_CONFIG_INVALID";
pub const LOCAL_MCP_START_FAILED: &str = "LOCAL_MCP_START_FAILED";
pub const LOCAL_MCP_START_TIMEOUT: &str = "LOCAL_MCP_START_TIMEOUT";
pub const LOCAL_MCP_SERVER_EXITED: &str = "LOCAL_MCP_SERVER_EXITED";
pub const LOCAL_MCP_SERVER_FAULTED: &str = "LOCAL_MCP_SERVER_FAULTED";
pub const LOCAL_MCP_PROTOCOL_ERROR: &str = "LOCAL_MCP_PROTOCOL_ERROR";
pub const LOCAL_MCP_INVALID_ARGUMENTS: &str = "LOCAL_MCP_INVALID_ARGUMENTS";
pub const LOCAL_MCP_TOOL_TIMEOUT: &str = "LOCAL_MCP_TOOL_TIMEOUT";
pub const LOCAL_MCP_CANCELLED: &str = "LOCAL_MCP_CANCELLED";
pub const LOCAL_MCP_APPROVAL_DENIED: &str = "LOCAL_MCP_APPROVAL_DENIED";
pub const LOCAL_MCP_APPROVAL_REQUIRED: &str = "LOCAL_MCP_APPROVAL_REQUIRED";
pub const LOCAL_MCP_RESULT_TOO_LARGE: &str = "LOCAL_MCP_RESULT_TOO_LARGE";
pub const LOCAL_MCP_CAPACITY: &str = "LOCAL_MCP_CAPACITY";
pub const LOCAL_MCP_TRANSPORT_UNSUPPORTED: &str = "LOCAL_MCP_TRANSPORT_UNSUPPORTED";
/// 远程服务器回 401：缺少或配错了鉴权请求头 / Bearer token；声明了 OAuth 的服务器表示需要
/// （重新）登录（刷新一次后仍 401，或还没登录过），状态转 `needs_auth`。
pub const LOCAL_MCP_AUTH_REQUIRED: &str = "LOCAL_MCP_AUTH_REQUIRED";
/// OAuth 登录失败：发现 / 注册 / 授权 / 换令牌任一步出错，或用户拒绝、超时、state 不符。
/// 说明只带协议错误码与步骤名，不带令牌、授权码或服务器原文。
pub const LOCAL_MCP_OAUTH_FAILED: &str = "LOCAL_MCP_OAUTH_FAILED";
/// 远程服务器回 403：凭据有效但权限不足。
pub const LOCAL_MCP_AUTH_FAILED: &str = "LOCAL_MCP_AUTH_FAILED";
/// 远程 URL 或其解析结果 / 重定向目标被出站规则拒绝（SSRF 防护）。
pub const LOCAL_MCP_URL_BLOCKED: &str = "LOCAL_MCP_URL_BLOCKED";
/// 宿主内部：user.db / 钥匙串暂不可用。不给模型，命令侧可重试。
pub const LOCAL_MCP_STORAGE_UNAVAILABLE: &str = "LOCAL_MCP_STORAGE_UNAVAILABLE";
/// 远程 mTLS 客户端证书 / 私钥文件读不到（不存在、无权限、不是文件）。
pub const LOCAL_MCP_CLIENT_CERT_UNREADABLE: &str = "LOCAL_MCP_CLIENT_CERT_UNREADABLE";
/// 客户端证书不可用：不是未加密 PEM、证书与私钥不配对，或文件在保存后被改过（SHA-256 不符）。
pub const LOCAL_MCP_CLIENT_CERT_INVALID: &str = "LOCAL_MCP_CLIENT_CERT_INVALID";
/// Agent 安装：配置里有明文密钥（必须写成 `${secret:…}` / `${env:…}` 引用）。
pub const LOCAL_MCP_INSTALL_SECRET_PLAINTEXT: &str = "LOCAL_MCP_INSTALL_SECRET_PLAINTEXT";
/// Agent 安装：预览票据未知、已用过、过期、不属于本对话，或预览后配置 / 启动器变了。
pub const LOCAL_MCP_INSTALL_TOKEN_EXPIRED: &str = "LOCAL_MCP_INSTALL_TOKEN_EXPIRED";
/// Agent 安装：无人值守模式下一律拒绝。
pub const LOCAL_MCP_INSTALL_UNATTENDED_DENIED: &str = "LOCAL_MCP_INSTALL_UNATTENDED_DENIED";
/// Agent 安装：用户在安装审批卡上点了「拒绝」。
pub const LOCAL_MCP_INSTALL_DENIED: &str = "LOCAL_MCP_INSTALL_DENIED";
/// Agent 安装（Q398，永久规则）：外部任务会话永远不能安装 MCP。登记审批（弹卡前）与 commit 两处拒绝，
/// 审批票据有效也不放行；不消费票据。
pub const LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED: &str =
    "LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED";
/// Agent 安装：draft 带了审批卡不展示、只能由用户在能力页手工配置的字段（`cwd` / `envFile`）；
/// 预览整体拒绝、不签票据。
pub const LOCAL_MCP_INSTALL_FIELD_FORBIDDEN: &str = "LOCAL_MCP_INSTALL_FIELD_FORBIDDEN";

/// 前端可原地重试的错误（瞬时失败）。
const RETRYABLE_CODES: &[&str] = &[
    LOCAL_MCP_START_TIMEOUT,
    LOCAL_MCP_SERVER_EXITED,
    LOCAL_MCP_CAPACITY,
    LOCAL_MCP_STORAGE_UNAVAILABLE,
];

/// 宿主内部错误：稳定码 + 已脱敏的说明。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpError {
    pub code: &'static str,
    pub message: String,
}

pub type McpResult<T> = Result<T, McpError>;

impl McpError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn config(message: impl Into<String>) -> Self {
        Self::new(LOCAL_MCP_CONFIG_INVALID, message)
    }

    pub fn not_found(server: &str) -> Self {
        Self::new(
            LOCAL_MCP_SERVER_NOT_FOUND,
            format!("MCP server `{server}` not found"),
        )
    }

    /// 存储层错误：原文只进日志，对外只给稳定码。
    pub fn storage(error: impl std::fmt::Display) -> Self {
        tracing::error!(error = %error, "local mcp storage operation failed");
        Self::new(LOCAL_MCP_STORAGE_UNAVAILABLE, "MCP storage unavailable")
    }

    pub fn to_serializable(&self) -> SerializableError {
        if RETRYABLE_CODES.contains(&self.code) {
            SerializableError::retryable(self.code, self.message.clone())
        } else {
            SerializableError::new(self.code, self.message.clone())
        }
    }

    /// 网关非 call 路由的出口：请求问题回 400，其余回 500；正文带稳定码。
    pub fn to_security(&self) -> SecurityError {
        let text = format!("{}: {}", self.code, self.message);
        match self.code {
            LOCAL_MCP_STORAGE_UNAVAILABLE => SecurityError::SandboxExecution(text),
            _ => SecurityError::Validation(text),
        }
    }
}

impl std::fmt::Display for McpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for McpError {}

impl From<McpError> for SerializableError {
    fn from(error: McpError) -> Self {
        error.to_serializable()
    }
}

impl From<rusqlite::Error> for McpError {
    fn from(error: rusqlite::Error) -> Self {
        Self::storage(error)
    }
}

impl From<SecurityError> for McpError {
    fn from(error: SecurityError) -> Self {
        Self::storage(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 设计 §14.1 P1 + 远程 R1 + Agent 安装（W3）全部错误码（登记册）；只供测试校验前缀与唯一性。
    const ALL_CODES: &[&str] = &[
        LOCAL_MCP_DISABLED,
        LOCAL_MCP_POLICY_BLOCKED,
        LOCAL_MCP_SERVER_NOT_FOUND,
        LOCAL_MCP_TOOL_NOT_FOUND,
        LOCAL_MCP_UNTRUSTED,
        LOCAL_MCP_CONFIG_INVALID,
        LOCAL_MCP_START_FAILED,
        LOCAL_MCP_START_TIMEOUT,
        LOCAL_MCP_SERVER_EXITED,
        LOCAL_MCP_SERVER_FAULTED,
        LOCAL_MCP_PROTOCOL_ERROR,
        LOCAL_MCP_INVALID_ARGUMENTS,
        LOCAL_MCP_TOOL_TIMEOUT,
        LOCAL_MCP_CANCELLED,
        LOCAL_MCP_APPROVAL_DENIED,
        LOCAL_MCP_APPROVAL_REQUIRED,
        LOCAL_MCP_RESULT_TOO_LARGE,
        LOCAL_MCP_CAPACITY,
        LOCAL_MCP_TRANSPORT_UNSUPPORTED,
        LOCAL_MCP_AUTH_REQUIRED,
        LOCAL_MCP_AUTH_FAILED,
        LOCAL_MCP_OAUTH_FAILED,
        LOCAL_MCP_URL_BLOCKED,
        LOCAL_MCP_STORAGE_UNAVAILABLE,
        LOCAL_MCP_CLIENT_CERT_UNREADABLE,
        LOCAL_MCP_CLIENT_CERT_INVALID,
        LOCAL_MCP_INSTALL_SECRET_PLAINTEXT,
        LOCAL_MCP_INSTALL_TOKEN_EXPIRED,
        LOCAL_MCP_INSTALL_UNATTENDED_DENIED,
        LOCAL_MCP_INSTALL_DENIED,
        LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED,
        LOCAL_MCP_INSTALL_FIELD_FORBIDDEN,
    ];

    #[test]
    fn codes_are_prefixed_and_unique() {
        let mut seen = std::collections::HashSet::new();
        for code in ALL_CODES {
            assert!(code.starts_with("LOCAL_MCP_"), "{code}");
            assert!(seen.insert(*code), "duplicate {code}");
        }
    }

    #[test]
    fn retryable_mapping_follows_transient_codes() {
        assert!(
            McpError::new(LOCAL_MCP_START_TIMEOUT, "x")
                .to_serializable()
                .retryable
        );
        assert!(
            !McpError::new(LOCAL_MCP_UNTRUSTED, "x")
                .to_serializable()
                .retryable
        );
    }
}
