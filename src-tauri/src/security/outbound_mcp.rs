//! 远程 MCP 出站档案。默认档案就是 [`super::outbound_url`]（web_research、skill_install 等直接用，
//! 不经过本模块）；MCP 只经 [`validate_mcp_url`] / [`check_redirect`] / [`is_mcp_allowed_resolved`]。
//!
//! 复用 [`super::outbound_url`] 的 IP 分类，只在三处有限放宽，每项一个具名常量：
//! - [`MCP_ALLOW_HTTP_LOOPBACK`]：允许 `http://` 访问 127.0.0.1 / [::1] / localhost（本机开发服务器）；
//! - [`MCP_ALLOW_NON_443_PORT`]：允许任意端口；
//! - [`MCP_ALLOW_PRIVATE_NETWORK_DEFAULT`]：私网 / 内网地址默认拒绝，按服务器的
//!   「允许访问内网地址」开关放行。
//!
//! 无论开关如何，链路本地（169.254/16、fe80::/10）与云厂商元数据地址始终拒绝；
//! 带 userinfo 的 URL 始终拒绝。

use super::outbound_url::{is_dns_fake_ip_transit, is_public_ip, OutboundUrlError};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// (a) 允许 http 访问本机回环（127.0.0.1、[::1]、localhost）。用户 2026-11-01 决定开启，信任卡标风险。
pub const MCP_ALLOW_HTTP_LOOPBACK: bool = true;
/// (b) 允许非 443 端口。用户 2026-11-01 决定开启，信任卡标风险。
pub const MCP_ALLOW_NON_443_PORT: bool = true;
/// (c) 私网 / 内网地址的全局默认：拒绝；服务器配置 `allowPrivateNetwork` 为 true 时才放行。
pub const MCP_ALLOW_PRIVATE_NETWORK_DEFAULT: bool = false;
/// 手动跟随重定向的上限（每跳重新校验）。
pub const MCP_MAX_REDIRECTS: usize = 3;

const SCHEME_HTTPS: &str = "https";
const SCHEME_HTTP: &str = "http";
const LOCALHOST: &str = "localhost";
/// `.localhost` 结尾的名字按 RFC 6761 也是回环。
const LOCALHOST_SUFFIX: &str = ".localhost";

/// 云厂商实例元数据地址：AWS / GCP / Azure / OCI 共用 169.254.169.254（已在链路本地段），
/// 阿里云 100.100.100.200，AWS IPv6 fd00:ec2::254。
const METADATA_V4: &[Ipv4Addr] = &[
    Ipv4Addr::new(169, 254, 169, 254),
    Ipv4Addr::new(100, 100, 100, 200),
];
const METADATA_V6: &[Ipv6Addr] = &[Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254)];

/// 一台服务器的出站规则；生产只经 [`McpOutboundRules::new`] 构造，测试可直接改字段。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McpOutboundRules {
    pub allow_http_loopback: bool,
    pub allow_non_443_port: bool,
    pub allow_private_network: bool,
}

impl McpOutboundRules {
    /// `allow_private_network`：服务器配置里的开关；为 false 时取全局默认。
    pub fn new(allow_private_network: bool) -> Self {
        Self {
            allow_http_loopback: MCP_ALLOW_HTTP_LOOPBACK,
            allow_non_443_port: MCP_ALLOW_NON_443_PORT,
            allow_private_network: allow_private_network || MCP_ALLOW_PRIVATE_NETWORK_DEFAULT,
        }
    }
}

/// 链路本地与元数据地址：任何档位都拒绝。
pub fn is_always_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_link_local()
                || METADATA_V4.contains(&v4)
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_always_blocked_ip(IpAddr::V4(mapped));
            }
            (v6.segments()[0] & 0xffc0) == 0xfe80
                || METADATA_V6.contains(&v6)
                || v6.is_unspecified()
                || v6.is_multicast()
        }
    }
}

pub fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map_or(v6.is_loopback(), |mapped| mapped.is_loopback()),
    }
}

/// 私网 / 内网：RFC1918、CGNAT 100.64/10、ULA fc00::/7。
pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_private() || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        }
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(mapped) => is_private_ip(IpAddr::V4(mapped)),
            None => (v6.segments()[0] & 0xfe00) == 0xfc00,
        },
    }
}

/// 单个地址是否可出站。`resolved`：来自域名解析（可接受 Fake-IP 中转段），否则是 URL 里的字面量。
pub fn is_mcp_allowed_ip(ip: IpAddr, rules: &McpOutboundRules, resolved: bool) -> bool {
    if is_always_blocked_ip(ip) {
        return false;
    }
    if is_loopback_ip(ip) {
        return rules.allow_http_loopback;
    }
    if is_private_ip(ip) {
        return rules.allow_private_network;
    }
    is_public_ip(ip) || (resolved && is_dns_fake_ip_transit(ip))
}

/// DNS 解析结果过滤（防重绑定）：回环答案只接受 `localhost` 名字本身，
/// 其他域名解析到回环一律拒绝；其余地址同 [`is_mcp_allowed_ip`]。
pub fn is_mcp_allowed_resolved(name: &str, ip: IpAddr, rules: &McpOutboundRules) -> bool {
    if is_loopback_ip(ip) {
        return rules.allow_http_loopback && is_localhost_name(name);
    }
    is_mcp_allowed_ip(ip, rules, true)
}

/// 主机名是否是回环名（`localhost` / `*.localhost`）。
pub fn is_localhost_name(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    lower == LOCALHOST || lower.ends_with(LOCALHOST_SUFFIX)
}

fn host_ip(url: &url::Url) -> Option<IpAddr> {
    match url.host()? {
        url::Host::Ipv4(v4) => Some(IpAddr::V4(v4)),
        url::Host::Ipv6(v6) => Some(IpAddr::V6(v6)),
        url::Host::Domain(_) => None,
    }
}

/// 校验远程 MCP 的 URL（只看 URL 本身；域名解析结果由宿主的 DNS resolver 再过滤一遍）。
pub fn validate_mcp_url(raw: &str, rules: &McpOutboundRules) -> Result<url::Url, OutboundUrlError> {
    let parsed = url::Url::parse(raw.trim()).map_err(|_| OutboundUrlError::Invalid)?;
    check_mcp_url(&parsed, rules)?;
    Ok(parsed)
}

/// 已解析 URL 的校验（重定向每一跳复用）。
pub fn check_mcp_url(url: &url::Url, rules: &McpOutboundRules) -> Result<(), OutboundUrlError> {
    if !url.username().is_empty() || url.password().is_some() {
        return Err(OutboundUrlError::Invalid);
    }
    let host = url.host_str().ok_or(OutboundUrlError::Invalid)?;
    let ip = host_ip(url);
    let loopback_host = ip.map_or_else(|| is_localhost_name(host), is_loopback_ip);
    match url.scheme() {
        SCHEME_HTTPS => {}
        SCHEME_HTTP if loopback_host && rules.allow_http_loopback => {}
        _ => return Err(OutboundUrlError::Insecure),
    }
    if url.port().is_some() && !rules.allow_non_443_port {
        return Err(OutboundUrlError::Insecure);
    }
    if loopback_host && !rules.allow_http_loopback {
        return Err(OutboundUrlError::Insecure);
    }
    if let Some(ip) = ip {
        if !is_mcp_allowed_ip(ip, rules, false) {
            return Err(OutboundUrlError::Insecure);
        }
    }
    Ok(())
}

/// 重定向一跳：最多 [`MCP_MAX_REDIRECTS`] 跳、不许 https→http、不许跨源（跨源时自定义鉴权头无法
/// 在 reqwest 的重定向钩子里摘掉，干脆拒绝），目标 URL 重新按档案校验。
/// `previous` 含首个请求的 URL（与 reqwest `Attempt::previous` 同义）。
pub fn check_redirect(
    next: &url::Url,
    previous: &[url::Url],
    rules: &McpOutboundRules,
) -> Result<(), RedirectRejection> {
    if previous.len() > MCP_MAX_REDIRECTS {
        return Err(RedirectRejection::TooMany);
    }
    let Some(last) = previous.last() else {
        return Err(RedirectRejection::CrossOrigin);
    };
    if last.scheme() == SCHEME_HTTPS && next.scheme() != SCHEME_HTTPS {
        return Err(RedirectRejection::Downgrade);
    }
    if last.origin() != next.origin() {
        return Err(RedirectRejection::CrossOrigin);
    }
    check_mcp_url(next, rules).map_err(|_| RedirectRejection::Blocked)
}

/// 重定向被拒的原因（进错误文本，不含 URL）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RedirectRejection {
    TooMany,
    Downgrade,
    CrossOrigin,
    Blocked,
}

impl std::fmt::Display for RedirectRejection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Self::TooMany => "too many redirects",
            Self::Downgrade => "redirect from https to http refused",
            Self::CrossOrigin => "cross-origin redirect refused",
            Self::Blocked => "redirect target is not an allowed address",
        };
        f.write_str(text)
    }
}

impl std::error::Error for RedirectRejection {}

#[cfg(test)]
#[path = "outbound_mcp_tests.rs"]
mod tests;
