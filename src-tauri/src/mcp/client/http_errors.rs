//! 远程传输（Streamable HTTP / 旧 HTTP+SSE）错误 → `LOCAL_MCP_*`（§8.3）。
//!
//! rmcp 把 reqwest 后端的失败包成 `StreamableHttpError<reqwest::Error>`，再装进
//! `DynamicTransportError`；`StreamableHttpError::Client(e)` 不声明 `source`，所以这里自己
//! 沿错误链往下走。识别出的错误一律用固定文本，不带响应体和 URL（可能含凭据回显）。

use super::super::codes::{
    McpError, LOCAL_MCP_AUTH_FAILED, LOCAL_MCP_AUTH_REQUIRED, LOCAL_MCP_PROTOCOL_ERROR,
    LOCAL_MCP_START_FAILED, LOCAL_MCP_TRANSPORT_UNSUPPORTED, LOCAL_MCP_URL_BLOCKED,
};
use super::super::constants_remote::{
    HTTP_STATUS_FORBIDDEN, HTTP_STATUS_TEXT_PREFIX, HTTP_STATUS_UNAUTHORIZED, LEGACY_SSE_STATUSES,
};
use super::sse_transport::LegacySseError;
use crate::security::outbound_mcp::RedirectRejection;
use rmcp::service::ClientInitializeError;
use rmcp::transport::streamable_http_client::StreamableHttpError;
use rmcp::transport::DynamicTransportError;
use std::error::Error as StdError;

type HttpError = StreamableHttpError<reqwest013::Error>;

const MSG_AUTH_REQUIRED: &str =
    "server requires authorization (HTTP 401); set the Authorization header or Bearer token";
const MSG_AUTH_FAILED: &str = "server refused the credentials (HTTP 403)";
const MSG_LEGACY_SSE: &str =
    "server does not speak Streamable HTTP (looks like the deprecated HTTP+SSE transport)";
const MSG_NOT_LEGACY_SSE: &str =
    "server speaks neither Streamable HTTP nor the deprecated HTTP+SSE transport";
const MSG_LEGACY_OPEN_FAILED: &str = "failed to open the HTTP+SSE event stream";
const MSG_URL_BLOCKED_PREFIX: &str = "request blocked by the outbound policy";

/// 解析器拒绝了某个域名的全部解析结果（私网 / 回环 / 元数据地址）。
#[derive(Debug)]
pub struct ResolveBlocked;

impl std::fmt::Display for ResolveBlocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("host resolved only to addresses that are not allowed")
    }
}

impl StdError for ResolveBlocked {}

/// 错误链上识别出的远程失败类别。
#[derive(Debug, Clone, PartialEq, Eq)]
enum RemoteFailure {
    AuthRequired,
    AuthFailed,
    /// 无会话时的 HTTP 状态（旧 HTTP+SSE 判定用）。
    Status(u16),
    /// 旧 HTTP+SSE 传输上的非 2xx（不再做传输判定）。
    LegacyStatus(u16),
    Blocked(String),
}

fn classify_legacy(error: &LegacySseError) -> Option<RemoteFailure> {
    match error {
        LegacySseError::Status(HTTP_STATUS_UNAUTHORIZED) => Some(RemoteFailure::AuthRequired),
        LegacySseError::Status(HTTP_STATUS_FORBIDDEN) => Some(RemoteFailure::AuthFailed),
        LegacySseError::Status(status) => Some(RemoteFailure::LegacyStatus(*status)),
        LegacySseError::Endpoint(rejection) => Some(RemoteFailure::Blocked(rejection.to_string())),
        _ => None,
    }
}

fn status_of_text(text: &str) -> Option<u16> {
    let rest = text.strip_prefix(HTTP_STATUS_TEXT_PREFIX)?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

fn classify_http(error: &HttpError) -> Option<RemoteFailure> {
    match error {
        StreamableHttpError::AuthRequired(_) => Some(RemoteFailure::AuthRequired),
        StreamableHttpError::InsufficientScope(_) => Some(RemoteFailure::AuthFailed),
        StreamableHttpError::HttpStatus(status) => Some(RemoteFailure::Status(status.status)),
        StreamableHttpError::UnexpectedServerResponse(text) => match status_of_text(text)? {
            HTTP_STATUS_UNAUTHORIZED => Some(RemoteFailure::AuthRequired),
            HTTP_STATUS_FORBIDDEN => Some(RemoteFailure::AuthFailed),
            status => Some(RemoteFailure::Status(status)),
        },
        StreamableHttpError::Client(inner) => classify_chain(inner),
        _ => None,
    }
}

fn classify_chain(start: &(dyn StdError + 'static)) -> Option<RemoteFailure> {
    let mut current: Option<&(dyn StdError + 'static)> = Some(start);
    while let Some(error) = current {
        if let Some(http) = error.downcast_ref::<HttpError>() {
            return classify_http(http);
        }
        if let Some(rejection) = error.downcast_ref::<RedirectRejection>() {
            return Some(RemoteFailure::Blocked(rejection.to_string()));
        }
        if let Some(blocked) = error.downcast_ref::<ResolveBlocked>() {
            return Some(RemoteFailure::Blocked(blocked.to_string()));
        }
        if let Some(failure) = error
            .downcast_ref::<LegacySseError>()
            .and_then(classify_legacy)
        {
            return Some(failure);
        }
        current = error.source();
    }
    None
}

fn classify_transport(error: &DynamicTransportError) -> Option<RemoteFailure> {
    let inner: &(dyn StdError + 'static) = error.error.as_ref();
    classify_chain(inner)
}

fn failure_error(failure: RemoteFailure, handshake: bool) -> Option<McpError> {
    match failure {
        RemoteFailure::AuthRequired => {
            Some(McpError::new(LOCAL_MCP_AUTH_REQUIRED, MSG_AUTH_REQUIRED))
        }
        RemoteFailure::AuthFailed => Some(McpError::new(LOCAL_MCP_AUTH_FAILED, MSG_AUTH_FAILED)),
        RemoteFailure::Blocked(reason) => Some(McpError::new(
            LOCAL_MCP_URL_BLOCKED,
            format!("{MSG_URL_BLOCKED_PREFIX}: {reason}"),
        )),
        RemoteFailure::Status(status) if handshake && LEGACY_SSE_STATUSES.contains(&status) => {
            Some(McpError::new(
                LOCAL_MCP_TRANSPORT_UNSUPPORTED,
                format!("{MSG_LEGACY_SSE} (HTTP {status})"),
            ))
        }
        RemoteFailure::Status(_) | RemoteFailure::LegacyStatus(_) => None,
    }
}

/// 握手失败是否该对同一 URL 改试旧 HTTP+SSE：只在 R1 判定为旧服务器（无会话的初始 POST
/// 收到 400 / 404 / 405，即 [`LOCAL_MCP_TRANSPORT_UNSUPPORTED`]）时回退；鉴权、出站拦截、超时等不回退。
pub fn should_fall_back_to_sse(error: &ClientInitializeError) -> bool {
    remote_init_error(error).is_some_and(|mapped| mapped.code == LOCAL_MCP_TRANSPORT_UNSUPPORTED)
}

/// 旧传输打开事件流阶段（GET + 等 endpoint）的失败。文本不带 URL 与响应体。
pub fn legacy_open_error(error: &LegacySseError) -> McpError {
    if let Some(mapped) = classify_chain(error).and_then(|failure| failure_error(failure, false)) {
        return mapped;
    }
    match error {
        LegacySseError::Status(status) if LEGACY_SSE_STATUSES.contains(status) => McpError::new(
            LOCAL_MCP_TRANSPORT_UNSUPPORTED,
            format!("{MSG_NOT_LEGACY_SSE} (HTTP {status})"),
        ),
        LegacySseError::NotEventStream => {
            McpError::new(LOCAL_MCP_TRANSPORT_UNSUPPORTED, MSG_NOT_LEGACY_SSE)
        }
        LegacySseError::Frame(_) | LegacySseError::ClosedBeforeEndpoint => {
            McpError::new(LOCAL_MCP_PROTOCOL_ERROR, error.to_string())
        }
        _ => McpError::new(
            LOCAL_MCP_START_FAILED,
            format!("{MSG_LEGACY_OPEN_FAILED}: {error}"),
        ),
    }
}

/// 调用期传输错误（`ServiceError::TransportSend`）中可识别的类别；其余交给通用映射。
pub fn remote_send_code(error: &DynamicTransportError) -> Option<&'static str> {
    let failure = classify_transport(error)?;
    failure_error(failure, false).map(|e| e.code)
}

/// 握手失败的远程专用映射；`None` 表示走通用的 `init_error`。
/// 握手阶段没有会话：初始请求收到 400 / 404 / 405 且响应体不是 JSON-RPC 错误
/// （是的话 rmcp 已经当作协议回应处理，不会走到这里）→ 判定为旧 HTTP+SSE。
pub fn remote_init_error(error: &ClientInitializeError) -> Option<McpError> {
    match error {
        ClientInitializeError::TransportError { error, .. } => {
            failure_error(classify_transport(error)?, true)
        }
        ClientInitializeError::LegacyFallbackFailed { discover, fallback } => {
            remote_init_error(fallback).or_else(|| remote_init_error(discover))
        }
        _ if error.is_authorization_required() => {
            Some(McpError::new(LOCAL_MCP_AUTH_REQUIRED, MSG_AUTH_REQUIRED))
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "http_errors_tests.rs"]
mod tests;
