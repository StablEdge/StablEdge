//! 远程连接共用的 reqwest 0.13 `Client`（§8.3）：出站档案、DNS 过滤、手动重定向校验、
//! 可选关闭系统代理；以及请求头构造（值标为敏感，错误文本只报头名）。
//! Streamable HTTP（[`super::http`]）与旧 HTTP+SSE（[`super::sse_transport`]）都从这里取。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_CONFIG_INVALID, LOCAL_MCP_START_FAILED};
use super::super::constants_remote::{REMOTE_CONNECT_TIMEOUT, REMOTE_READ_TIMEOUT};
use super::client_cert;
use super::http_errors::ResolveBlocked;
use super::remote_plan::RemotePlan;
use crate::security::outbound_mcp::{check_redirect, is_mcp_allowed_resolved, McpOutboundRules};
use reqwest013::dns::{Addrs, Name, Resolve, Resolving};
use reqwest013::header::{HeaderMap, HeaderName, HeaderValue};
use std::net::SocketAddr;
use std::sync::{Arc, Once};
use tokio_rustls::rustls;

/// 查 DNS 时的占位端口（reqwest 会换成 URL 的实际端口）。
const RESOLVE_PLACEHOLDER_PORT: u16 = 0;

static RING_PROVIDER: Once = Once::new();

/// reqwest 0.13 用 `rustls-no-provider`：建 Client 前必须有进程级默认 provider，
/// 否则 build 时 panic。已被别处装过时 `install_default` 返回 Err，忽略即可。
fn ensure_ring_provider() {
    RING_PROVIDER.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// 防 DNS 重绑定：解析结果逐个按 MCP 档案过滤，全被拒时连接失败。
/// 走系统代理时目标域名由代理解析，这一层不生效；URL 字面量与重定向校验仍然生效
/// （确认卡上有对应的风险项 `remote_proxy_dns_unfiltered`）。
pub(super) struct McpResolver {
    pub(super) rules: McpOutboundRules,
}

impl Resolve for McpResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let rules = self.rules;
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let found = tokio::net::lookup_host((host.as_str(), RESOLVE_PLACEHOLDER_PORT)).await?;
            let allowed: Vec<SocketAddr> = found
                .filter(|addr| is_mcp_allowed_resolved(&host, addr.ip(), &rules))
                .collect();
            if allowed.is_empty() {
                return Err(Box::new(ResolveBlocked) as Box<dyn std::error::Error + Send + Sync>);
            }
            let addrs: Addrs = Box::new(allowed.into_iter());
            Ok(addrs)
        })
    }
}

/// 只跟随保留方法和请求体的 307 / 308（301/302/303 会把 POST 改成无体 GET，丢掉 JSON-RPC 消息，
/// 与 rmcp 默认客户端一致地停下、按普通非 2xx 响应报错）；每跳过 [`check_redirect`]。
fn redirect_policy(rules: McpOutboundRules) -> reqwest013::redirect::Policy {
    reqwest013::redirect::Policy::custom(move |attempt| {
        let preserves_body = matches!(
            attempt.status(),
            reqwest013::StatusCode::TEMPORARY_REDIRECT | reqwest013::StatusCode::PERMANENT_REDIRECT
        );
        if !preserves_body {
            return attempt.stop();
        }
        match check_redirect(attempt.url(), attempt.previous(), &rules) {
            Ok(()) => attempt.follow(),
            Err(rejection) => attempt.error(rejection),
        }
    })
}

/// 按计划建 Client：两种远程传输共用同一套出站限制。
pub fn build_client(plan: &RemotePlan) -> McpResult<reqwest013::Client> {
    ensure_ring_provider();
    let rules = McpOutboundRules::new(plan.allow_private_network);
    let mut builder = reqwest013::Client::builder()
        .connect_timeout(REMOTE_CONNECT_TIMEOUT)
        .read_timeout(REMOTE_READ_TIMEOUT)
        .redirect(redirect_policy(rules))
        .dns_resolver(Arc::new(McpResolver { rules }));
    if plan.no_system_proxy {
        builder = builder.no_proxy();
    }
    #[cfg(test)]
    for root in &plan.extra_roots {
        builder = builder.add_root_certificate(root.clone());
    }
    let cert = plan.client_cert.as_ref();
    builder = client_cert::apply(builder, cert)?;
    builder.build().map_err(|_| {
        client_cert::build_error(cert).unwrap_or_else(|| {
            McpError::new(LOCAL_MCP_START_FAILED, "failed to build the HTTP client")
        })
    })
}

/// 头值不进错误文本（可能就是凭据），只报头名。
pub fn header_pair(name: &str, value: &str) -> McpResult<(HeaderName, HeaderValue)> {
    let invalid = || {
        McpError::new(
            LOCAL_MCP_CONFIG_INVALID,
            format!("header `{name}` is invalid"),
        )
    };
    let header_name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| invalid())?;
    let mut header_value = HeaderValue::from_str(value).map_err(|_| invalid())?;
    header_value.set_sensitive(true);
    Ok((header_name, header_value))
}

/// 计划里的全部请求头（含 Authorization 原样）：旧 HTTP+SSE 传输的 GET 与每个 POST 都带上。
pub fn header_map(plan: &RemotePlan) -> McpResult<HeaderMap> {
    let mut map = HeaderMap::new();
    for (name, value) in &plan.headers {
        let (header_name, header_value) = header_pair(name, value)?;
        map.insert(header_name, header_value);
    }
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::super::remote_plan::test_plan;
    use super::*;
    use reqwest013::header::AUTHORIZATION;

    #[test]
    fn client_builds_with_the_ring_provider() {
        assert!(build_client(&test_plan(&[])).is_ok());
    }

    #[test]
    fn header_map_keeps_values_sensitive_and_errors_omit_values() {
        let map = header_map(&test_plan(&[("authorization", "Bearer tok-1")])).unwrap();
        let value = map.get(AUTHORIZATION).unwrap();
        assert!(value.is_sensitive());
        assert!(!format!("{value:?}").contains("tok-1"));
        let error = header_map(&test_plan(&[("x-key", "bad\nsecret-value")])).unwrap_err();
        assert_eq!(error.code, LOCAL_MCP_CONFIG_INVALID);
        assert!(!error.message.contains("secret-value"));
    }

    #[tokio::test]
    async fn resolver_rejects_names_answering_with_loopback() {
        let resolver = McpResolver {
            rules: McpOutboundRules::new(false),
        };
        let name: Name = "localhost".parse().unwrap();
        assert!(resolver.resolve(name).await.is_ok());
        let literal: Name = "127.0.0.1".parse().unwrap();
        assert!(resolver.resolve(literal).await.is_err());
    }
}
