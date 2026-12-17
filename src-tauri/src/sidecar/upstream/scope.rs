//! 出口放行范围的通用判断（对齐稿 v0.1 §3.4「安全」；与 Me 12-10 定的互斥规则）。
//!
//! 范围由 [`super::authority`] 给出，这里只按范围卡 scheme 和 IP，两种范围互斥：
//! - [`UpstreamScope::PublicHttpsOnly`]（默认）：只许 https；地址必须是真公网，域名解析结果另接受
//!   Fake-IP 中转段（与 `security::outbound_url` 同一套分类）。落到回环、私网回
//!   `UPSTREAM_PRIVATE_ADDRESS`。
//! - [`UpstreamScope::TrustedLocal`]：许 http；地址必须在回环或私网（RFC1918、CGNAT、ULA），落到公网
//!   （含 Fake-IP，说明实际走代理去了公网）回 `UPSTREAM_PUBLIC_ADDRESS`。
//! - 链路本地、云元数据、未指定、广播、组播：任何范围都拒，回 `UPSTREAM_BLOCKED_ADDRESS`。
//!
//! 域名先解析、逐个地址判、判过的地址钉住去连接（防 DNS rebinding），钉住在中继里做。

use std::net::IpAddr;

use crate::ipc::sidecar_pipe_codes as codes;
use crate::security::outbound_mcp::{is_always_blocked_ip, is_loopback_ip, is_private_ip};
use crate::security::outbound_url::{is_dns_fake_ip_transit, is_public_ip};

const HTTPS: &str = "https";
const HTTP: &str = "http";

/// 出口放行范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum UpstreamScope {
    /// 只许 https、公网地址。没装代填实现时一律用它。
    PublicHttpsOnly,
    /// 放行 http、回环和私网地址（用户确认过的本机、局域网服务）。
    TrustedLocal,
}

/// 按范围检查 scheme。返回错误码。
pub(crate) fn check_scheme(scope: UpstreamScope, url: &url::Url) -> Result<(), &'static str> {
    match (scope, url.scheme()) {
        (_, HTTPS) | (UpstreamScope::TrustedLocal, HTTP) => Ok(()),
        (UpstreamScope::PublicHttpsOnly, HTTP) => Err(codes::UPSTREAM_SCHEME_NOT_ALLOWED),
        _ => Err(codes::UPSTREAM_URL_INVALID),
    }
}

/// 按范围检查一个地址。`resolved`：来自域名解析（可接受 Fake-IP），否则是 URL 里的 IP 字面量。
pub(crate) fn check_ip(
    scope: UpstreamScope,
    ip: IpAddr,
    resolved: bool,
) -> Result<(), &'static str> {
    if is_always_blocked_ip(ip) {
        return Err(codes::UPSTREAM_BLOCKED_ADDRESS);
    }
    let local = is_loopback_ip(ip) || is_private_ip(ip);
    match scope {
        UpstreamScope::PublicHttpsOnly => {
            if is_public_ip(ip) || (resolved && is_dns_fake_ip_transit(ip)) {
                Ok(())
            } else if local {
                Err(codes::UPSTREAM_PRIVATE_ADDRESS)
            } else {
                Err(codes::UPSTREAM_BLOCKED_ADDRESS)
            }
        }
        UpstreamScope::TrustedLocal => {
            if local {
                Ok(())
            } else if is_public_ip(ip) || is_dns_fake_ip_transit(ip) {
                Err(codes::UPSTREAM_PUBLIC_ADDRESS)
            } else {
                Err(codes::UPSTREAM_BLOCKED_ADDRESS)
            }
        }
    }
}

#[cfg(test)]
#[path = "scope_tests.rs"]
mod tests;
