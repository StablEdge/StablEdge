//! 远程 MCP 的通用 OAuth 2.1 客户端（MCP 授权规范），不绑任何厂商。
//!
//! - [`discovery`]：`WWW-Authenticate` 质询解析、受保护资源元数据（RFC 9728）与授权服务器元数据
//!   （RFC 8414 / OIDC Discovery）的地址推导和校验、scope / resource 选择；
//! - [`pkce`]：PKCE S256（RFC 7636）与 `state`；
//! - [`authorize`]：授权地址拼装（含 RFC 8707 `resource`）；
//! - [`loopback`]：`http://127.0.0.1:<随机端口>/callback` 一次性回调监听（state 校验、10 分钟超时）；
//! - [`http`]：发现 / 动态注册（RFC 7591）/ 换令牌 / 刷新 / 吊销的 HTTP 调用（出站规则同远程 MCP）；
//! - [`tokens`]：令牌集与客户端注册信息的存储格式、令牌响应解析；
//! - [`flow`]：把以上串成「发现 → 注册 → 授权 → 换令牌」与「刷新」；
//! - [`single_flight`]：同一服务器同一时刻只有一个刷新；
//! - [`config`]：配置里 `oauth` 字段的校验；
//! - [`service`]：终端桥用的登录服务层（`begin → FlowStarted`、`complete_manual`、`cancel`，方案 C O1）。
//!
//! 令牌只在宿主内存与钥匙串（`oauth.token` / `oauth.client`）：不进日志、不进错误文本、
//! 不进 sidecar / 模型可见的任何响应。错误只带协议错误码与步骤名。

pub mod authorize;
pub mod config;
pub mod discovery;
pub mod flow;
pub mod http;
pub mod loopback;
pub mod pkce;
pub mod service;
pub mod single_flight;
pub mod tokens;

use super::codes::{McpError, LOCAL_MCP_OAUTH_FAILED};

/// OAuth 失败：只带步骤名与（可选）协议错误码，不带服务器原文。
pub(crate) fn failed(step: &str, detail: impl std::fmt::Display) -> McpError {
    McpError::new(LOCAL_MCP_OAUTH_FAILED, format!("oauth {step}: {detail}"))
}

/// 协议错误码只保留 `[a-z_]`、截断到 64 字符，防止服务器借 `error` 字段塞任意文本。
pub(crate) fn safe_error_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_lowercase() || *c == '_')
        .take(64)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_codes_are_sanitised() {
        assert_eq!(safe_error_code("invalid_grant"), "invalid_grant");
        assert_eq!(
            safe_error_code("bad <script> token=abc"),
            "badscripttokenabc"
        );
        assert_eq!(safe_error_code(&"a".repeat(200)).len(), 64);
        let error = failed("token", "invalid_grant");
        assert_eq!(error.code, LOCAL_MCP_OAUTH_FAILED);
        assert_eq!(error.message, "oauth token: invalid_grant");
    }
}
