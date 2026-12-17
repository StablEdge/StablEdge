//! 远程连接（§8.3）：宿主自建 reqwest 0.13 `Client`（[`super::http_client`]：出站档案、DNS 过滤、
//! 手动重定向校验、可选关闭系统代理）。
//!
//! - `transport: "http"`：交给 rmcp 的 `StreamableHttpClientTransport::with_client`；初始 POST 被判定为
//!   旧服务器（[`should_fall_back_to_sse`]）时，对同一 URL 改走旧 HTTP+SSE（只在本次连接内，不改配置），
//!   并在连接事件里记一条（URL 不带查询参数）。
//! - `transport: "sse"`：直接走旧 HTTP+SSE（[`super::sse_transport`]）。
//!
//! Streamable HTTP 的会话 id 由 rmcp 管理、只在内存；会话过期（404）由 rmcp 重新初始化。
//! 远程没有进程树、Job 和 stderr。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_START_TIMEOUT};
use super::super::constants_remote::{
    REMOTE_CONTROL_REQUEST_TIMEOUT, REMOTE_MAX_CONCURRENT_REQUESTS,
};
use super::connection::{init_error, lifecycle, Connection};
use super::handler::McpClientHandler;
use super::http_client::{build_client, header_pair};
use super::http_errors::{remote_init_error, should_fall_back_to_sse};
use super::remote_plan::RemotePlan;
use super::sse_transport;
use reqwest013::header::AUTHORIZATION;
use rmcp::model::ProtocolVersion;
use rmcp::service::{ClientInitializeError, RunningService};
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::{serve_client_with_lifecycle, ClientLifecycleMode, RoleClient};
use std::collections::HashMap;
use std::time::Duration;
use tokio::time::Instant;

const BEARER_PREFIX: &str = "Bearer ";

/// rmcp 的 HTTP 传输会把服务器响应体、带查询参数的 URL 原样写进 warn / error 级日志，
/// 绕过宿主的打码器。这些错误已由本模块打码后写进服务器事件日志，原始输出关掉。
const QUIET_TRANSPORT_DIRECTIVES: &[&str] = &[
    "rmcp::transport::worker=off",
    "rmcp::transport::streamable_http_client=off",
    "rmcp::transport::common=off",
];

/// 宿主日志过滤器叠加：关闭 rmcp HTTP 传输的原始日志。
pub fn quiet_transport_logs(
    filter: tracing_subscriber::EnvFilter,
) -> tracing_subscriber::EnvFilter {
    QUIET_TRANSPORT_DIRECTIVES
        .iter()
        .filter_map(|directive| directive.parse().ok())
        .fold(filter, |filter, directive| filter.add_directive(directive))
}

/// 旧 HTTP+SSE 属于 2024-11-05 协议：只说这一传输的服务器都实现该版本的 `initialize`，
/// 所以不走 Auto（`server/discover` 探测在旧服务器上只会白等），直接按该版本握手。
fn legacy_sse_version() -> ProtocolVersion {
    ProtocolVersion::V_2024_11_05
}

/// 回退记录里的地址：去掉查询参数与片段（可能含凭据）。
fn url_for_log(url: &url::Url) -> String {
    let mut shown = url.clone();
    shown.set_query(None);
    shown.set_fragment(None);
    shown.to_string()
}

/// 回退时写进连接事件的文本。
fn fallback_message(url: &url::Url) -> String {
    format!(
        "server does not speak Streamable HTTP; falling back to HTTP+SSE (legacy) for this connection: {}",
        url_for_log(url)
    )
}

/// Bearer 形式的 Authorization 交给 rmcp 的 `auth_header`（它在所有请求上用 `bearer_auth`）；
/// 其余（含非 Bearer 的 Authorization）作为自定义头。
fn transport_config(plan: &RemotePlan) -> McpResult<StreamableHttpClientTransportConfig> {
    let mut config = StreamableHttpClientTransportConfig::with_uri(plan.url.as_str())
        .max_concurrent_requests(REMOTE_MAX_CONCURRENT_REQUESTS)
        .control_request_timeout(REMOTE_CONTROL_REQUEST_TIMEOUT)
        .reinit_on_expired_session(true);
    let mut custom = HashMap::new();
    for (name, value) in &plan.headers {
        if name == AUTHORIZATION.as_str() {
            if let Some(token) = value.strip_prefix(BEARER_PREFIX) {
                config = config.auth_header(token.trim());
                continue;
            }
        }
        let (header_name, header_value) = header_pair(name, value)?;
        custom.insert(header_name, header_value);
    }
    Ok(config.custom_headers(custom))
}

fn handshake_timeout(startup_timeout: Duration) -> McpError {
    McpError::new(
        LOCAL_MCP_START_TIMEOUT,
        format!(
            "remote server did not finish the handshake within {}s",
            startup_timeout.as_secs()
        ),
    )
}

type Service = RunningService<RoleClient, McpClientHandler>;

/// 旧 HTTP+SSE：GET 事件流、等 endpoint、`initialize`。整段受 `deadline` 约束。
async fn open_legacy_sse(
    plan: &RemotePlan,
    handler: McpClientHandler,
    deadline: Instant,
    startup_timeout: Duration,
) -> McpResult<Service> {
    let masker = handler.masker.clone();
    let handler = handler.with_protocol_version(legacy_sse_version());
    let attempt = async {
        let transport = sse_transport::connect(plan).await?;
        serve_client_with_lifecycle(handler, transport, ClientLifecycleMode::Initialize)
            .await
            .map_err(|e| remote_init_error(&e).unwrap_or_else(|| init_error(e, &masker)))
    };
    tokio::time::timeout_at(deadline, attempt)
        .await
        .map_err(|_| handshake_timeout(startup_timeout))?
}

/// Streamable HTTP 握手；返回 rmcp 原始错误，由调用方决定是否回退。
async fn open_streamable(
    plan: &RemotePlan,
    handler: McpClientHandler,
    deadline: Instant,
    startup_timeout: Duration,
) -> McpResult<Result<Service, ClientInitializeError>> {
    let client = build_client(plan)?;
    let transport = StreamableHttpClientTransport::with_client(client, transport_config(plan)?);
    tokio::time::timeout_at(
        deadline,
        serve_client_with_lifecycle(handler, transport, lifecycle()),
    )
    .await
    .map_err(|_| handshake_timeout(startup_timeout))
}

impl Connection {
    pub async fn open_remote(
        plan: &RemotePlan,
        handler: McpClientHandler,
        startup_timeout: Duration,
    ) -> McpResult<Self> {
        let masker = handler.masker.clone();
        let progress = handler.progress.clone();
        let events = handler.events.clone();
        let deadline = Instant::now() + startup_timeout;
        let service = if plan.legacy_sse {
            open_legacy_sse(plan, handler, deadline, startup_timeout).await?
        } else {
            match open_streamable(plan, handler.clone(), deadline, startup_timeout).await? {
                Ok(service) => service,
                Err(error) if should_fall_back_to_sse(&error) => {
                    events.transport(&masker.apply(&fallback_message(&plan.url)));
                    open_legacy_sse(plan, handler, deadline, startup_timeout).await?
                }
                Err(error) => {
                    return Err(
                        remote_init_error(&error).unwrap_or_else(|| init_error(error, &masker))
                    )
                }
            }
        };
        Ok(Self::from_service(service, masker, progress))
    }
}

#[cfg(test)]
mod tests {
    use super::super::remote_plan::test_plan;
    use super::*;
    use crate::mcp::codes::LOCAL_MCP_CONFIG_INVALID;

    #[test]
    fn invalid_header_value_error_omits_the_value() {
        let error = transport_config(&test_plan(&[("x-key", "bad\nsecret-value")])).unwrap_err();
        assert_eq!(error.code, LOCAL_MCP_CONFIG_INVALID);
        assert!(!error.message.contains("secret-value"));
    }

    #[test]
    fn bearer_and_custom_headers_are_accepted() {
        assert!(transport_config(&test_plan(&[
            ("authorization", "Bearer tok-1"),
            ("x-api-key", "k-1")
        ]))
        .is_ok());
        assert!(transport_config(&test_plan(&[("authorization", "Basic abc")])).is_ok());
    }

    #[test]
    fn quiet_directives_all_parse() {
        for directive in QUIET_TRANSPORT_DIRECTIVES {
            assert!(directive
                .parse::<tracing_subscriber::filter::Directive>()
                .is_ok());
        }
    }

    #[test]
    fn fallback_log_drops_the_query_string() {
        let url = url::Url::parse("https://mcp.example.com/mcp?key=qwerty#x").unwrap();
        let message = fallback_message(&url);
        assert!(message.contains("https://mcp.example.com/mcp"));
        assert!(!message.contains("qwerty"));
        assert!(!message.contains('?'));
    }

    #[test]
    fn legacy_sse_handshake_uses_the_2024_protocol() {
        assert_eq!(legacy_sse_version().as_str(), "2024-11-05");
        assert!(legacy_sse_version().has_initialize());
    }
}
