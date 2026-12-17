//! 共用 HTTPS 出网 URL 策略（SSRF 防护）。
//!
//! `skill_install` 与 `web_research` 必须共用本模块，禁止平行复制规则。
//! 常量见 [`MAX_REDIRECTS`] / [`HTTPS_PORT`]。
//!
//! ## Clash Fake-IP
//!
//! 本机开启 Clash / Surge 等 **Fake-IP** 时，系统 DNS 会把公网域名解析到
//! `198.18.0.0/15`。该段不是可达公网，但也不是内网服务；拒绝它会导致
//! `web_research` / `skill_install` 在常见桌面代理环境下全部失败。
//!
//! 策略：
//! - **域名**解析结果可为公网 IP，或 Fake-IP 中转段；
//! - **IP 字面量**主机仍只允许真公网（禁止直接请求 `https://198.18.x.x/`）。
//!
//! ## 默认档案与 MCP 档案
//!
//! 本模块就是默认档案：现有调用方（`web_research`、`skill_install`、更新图片）
//! 直接调 [`validate_https_url`] / [`resolve_public_addresses`]，行为不变。远程 MCP 不经过
//! 本模块的校验入口，而是调 [`super::outbound_mcp::validate_mcp_url`]：复用这里的 IP 分类，
//! 在其上做有限放宽。

use std::net::{IpAddr, SocketAddr};

/// HTTPS 默认端口；非此端口拒绝（与 skill_install 历史行为一致）。
pub const HTTPS_PORT: u16 = 443;

/// 跟随重定向的最大次数（含首次请求的后续跳转上限语义由调用方循环控制）。
pub const MAX_REDIRECTS: usize = 5;

/// URL 策略错误（调用方映射到领域错误）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutboundUrlError {
    Invalid,
    Insecure,
}

/// 校验为可出站的 HTTPS URL：禁止 userinfo、非 443 端口、非 https。
pub fn validate_https_url(raw: &str) -> Result<url::Url, OutboundUrlError> {
    let parsed = url::Url::parse(raw).map_err(|_| OutboundUrlError::Invalid)?;
    if parsed.scheme() != "https" {
        return Err(OutboundUrlError::Insecure);
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none() {
        return Err(OutboundUrlError::Invalid);
    }
    if parsed.port().is_some_and(|port| port != HTTPS_PORT) {
        return Err(OutboundUrlError::Insecure);
    }
    // IP 字面量主机：仅真公网（不含 Fake-IP 中转段）。
    if let Ok(ip) = parsed.host_str().unwrap_or_default().parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err(OutboundUrlError::Insecure);
        }
    }
    Ok(parsed)
}

/// DNS 解析并将结果限制为可出站地址。
///
/// 域名：公网 IP 或 Clash Fake-IP 中转段；任一私网/回环等则拒绝。
/// IP 字面量：已在 [`validate_https_url`] 收紧为真公网。
pub async fn resolve_public_addresses(
    url: &url::Url,
) -> Result<(String, Vec<SocketAddr>), OutboundUrlError> {
    let host = url.host_str().ok_or(OutboundUrlError::Invalid)?.to_string();

    if let Ok(ip) = host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err(OutboundUrlError::Insecure);
        }
        return Ok((host, vec![SocketAddr::new(ip, HTTPS_PORT)]));
    }

    let addresses = tokio::net::lookup_host((host.as_str(), HTTPS_PORT))
        .await
        .map_err(|_| OutboundUrlError::Invalid)?
        .collect::<Vec<_>>();
    if addresses.is_empty()
        || addresses
            .iter()
            .any(|address| !is_allowed_resolved_ip(address.ip()))
    {
        return Err(OutboundUrlError::Insecure);
    }
    Ok((host, addresses))
}

/// DNS 解析结果是否允许出站：真公网，或 Fake-IP 中转。
pub fn is_allowed_resolved_ip(ip: IpAddr) -> bool {
    is_public_ip(ip) || is_dns_fake_ip_transit(ip)
}

/// Clash / Surge Fake-IP 常用段 `198.18.0.0/15`（含 198.19.x）。
pub fn is_dns_fake_ip_transit(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            octets[0] == 198 && matches!(octets[1], 18 | 19)
        }
        IpAddr::V6(_) => false,
    }
}

/// 判断 IP 是否为真公网（不含 Fake-IP / 私网 / 保留段）。
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let octets = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_documentation()
                || ip.is_unspecified()
                || ip.is_multicast()
                || octets[0] == 0
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
                || (octets[0] == 198 && matches!(octets[1], 18 | 19))
                || octets[0] >= 240)
        }
        IpAddr::V6(ip) => {
            let segments = ip.segments();
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(mapped));
            }
            !(ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || (segments[0] & 0xfe00) == 0xfc00
                || (segments[0] & 0xffc0) == 0xfe80
                || (segments[0] == 0x2001 && segments[1] == 0x0db8))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_and_reserved_addresses_are_rejected() {
        for address in [
            "127.0.0.1",
            "10.0.0.1",
            "169.254.1.1",
            "192.168.1.1",
            "100.64.0.1",
            "198.18.0.1",
            "224.0.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "2001:db8::1",
        ] {
            let ip = address.parse::<IpAddr>().expect("ip");
            assert!(!is_public_ip(ip), "{address} must not be public");
        }
        assert!(is_public_ip("1.1.1.1".parse().expect("public ip")));
        assert!(is_public_ip(
            "2606:4700:4700::1111".parse().expect("public ipv6")
        ));
    }

    #[test]
    fn clash_fake_ip_allowed_only_as_dns_transit() {
        let fake: IpAddr = "198.18.3.113".parse().expect("fake-ip");
        assert!(!is_public_ip(fake));
        assert!(is_dns_fake_ip_transit(fake));
        assert!(is_allowed_resolved_ip(fake));
        assert_eq!(
            validate_https_url("https://198.18.3.113/"),
            Err(OutboundUrlError::Insecure)
        );
        assert!(validate_https_url("https://example.com/").is_ok());
    }

    #[test]
    fn non_standard_https_ports_are_rejected() {
        assert_eq!(
            validate_https_url("https://example.com:8443/skill.zip"),
            Err(OutboundUrlError::Insecure)
        );
    }

    #[test]
    fn https_without_userinfo_is_accepted() {
        assert!(validate_https_url("https://example.com/path").is_ok());
    }

    /// 回归：MCP 档案放开的回环 / 非 443 / 私网，默认档案仍然全部拒绝。
    #[test]
    fn default_profile_keeps_rejecting_mcp_relaxations() {
        for raw in [
            "http://127.0.0.1:8080/mcp",
            "http://localhost:3000/mcp",
            "https://127.0.0.1/",
            "https://10.0.0.1/",
            "https://192.168.1.2/",
            "https://example.com:8443/",
            "http://example.com/a",
        ] {
            assert_eq!(
                validate_https_url(raw),
                Err(OutboundUrlError::Insecure),
                "{raw}"
            );
        }
        assert_eq!(
            validate_https_url("https://user:pass@example.com/"),
            Err(OutboundUrlError::Invalid)
        );
    }

    #[tokio::test]
    async fn default_resolution_still_rejects_literal_private_hosts() {
        let url = url::Url::parse("https://127.0.0.1/").expect("url");
        assert_eq!(
            resolve_public_addresses(&url).await,
            Err(OutboundUrlError::Insecure)
        );
        let public = url::Url::parse("https://1.1.1.1/").expect("url");
        let (_, addrs) = resolve_public_addresses(&public).await.expect("public");
        assert_eq!(addrs[0].port(), HTTPS_PORT);
    }

    #[test]
    fn http_and_userinfo_are_rejected() {
        assert_eq!(
            validate_https_url("http://example.com/a"),
            Err(OutboundUrlError::Insecure)
        );
        assert_eq!(
            validate_https_url("https://user:pass@example.com/a"),
            Err(OutboundUrlError::Invalid)
        );
    }
}
