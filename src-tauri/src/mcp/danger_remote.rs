//! 远程服务器确认卡上的风险项（§8.3、§10.2）。只提示，不阻止启用；真正的出站拦截在
//! [`crate::security::outbound_mcp`]。

use super::constants_remote::{
    DANGER_REMOTE_HTTP_LOOPBACK, DANGER_REMOTE_NON_443, DANGER_REMOTE_NO_PROXY,
    DANGER_REMOTE_PRIVATE_NETWORK, DANGER_REMOTE_PROXY_DNS, DANGER_REMOTE_URL_QUERY,
};
use super::types::McpDangerHit;
use crate::security::outbound_mcp::{is_localhost_name, is_loopback_ip, is_private_ip};
use std::net::IpAddr;

const SCHEME_HTTP: &str = "http";
const HTTPS_PORT: u16 = 443;
const QUERY_NAME_SEPARATOR: &str = ", ";

fn host_ip(url: &url::Url) -> Option<IpAddr> {
    match url.host()? {
        url::Host::Ipv4(v4) => Some(IpAddr::V4(v4)),
        url::Host::Ipv6(v6) => Some(IpAddr::V6(v6)),
        url::Host::Domain(_) => None,
    }
}

/// `url` 解析失败时不出风险项（配置校验会报错）。查询参数只列名字，不列值（可能是凭据）。
pub fn detect_remote(
    url: &str,
    no_system_proxy: bool,
    allow_private_network: bool,
) -> Vec<McpDangerHit> {
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return Vec::new();
    };
    let host = parsed.host_str().unwrap_or_default().to_owned();
    let ip = host_ip(&parsed);
    let mut hits = Vec::new();
    let mut push = |kind: &str, detail: String| {
        hits.push(McpDangerHit {
            kind: kind.to_owned(),
            detail,
        });
    };
    let loopback = ip.map_or_else(|| is_localhost_name(&host), is_loopback_ip);
    if parsed.scheme() == SCHEME_HTTP && loopback {
        push(DANGER_REMOTE_HTTP_LOOPBACK, host.clone());
    }
    if allow_private_network || ip.is_some_and(is_private_ip) {
        push(DANGER_REMOTE_PRIVATE_NETWORK, host.clone());
    }
    if let Some(port) = parsed
        .port_or_known_default()
        .filter(|port| *port != HTTPS_PORT)
    {
        push(DANGER_REMOTE_NON_443, port.to_string());
    }
    // 经系统代理时目标域名由代理解析，宿主的 DNS 过滤层不生效（§8.3.1），
    // 内网 / 回环过滤只对 URL 本身（及重定向、endpoint）生效。
    if no_system_proxy {
        push(DANGER_REMOTE_NO_PROXY, host);
    } else {
        push(DANGER_REMOTE_PROXY_DNS, host);
    }
    if parsed.query().is_some_and(|query| !query.is_empty()) {
        let names: Vec<String> = parsed
            .query_pairs()
            .map(|(name, _)| name.into_owned())
            .collect();
        push(DANGER_REMOTE_URL_QUERY, names.join(QUERY_NAME_SEPARATOR));
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(url: &str, no_proxy: bool, private: bool) -> Vec<String> {
        detect_remote(url, no_proxy, private)
            .into_iter()
            .map(|hit| hit.kind)
            .collect()
    }

    #[test]
    fn plain_https_only_flags_the_proxy_choice() {
        assert_eq!(
            kinds("https://mcp.example.com/mcp", true, false),
            vec![DANGER_REMOTE_NO_PROXY]
        );
        assert_eq!(
            kinds("https://mcp.example.com:443/mcp", false, false),
            vec![DANGER_REMOTE_PROXY_DNS]
        );
    }

    #[test]
    fn system_proxy_flags_unfiltered_dns_exactly_once() {
        let hits = detect_remote("https://mcp.example.com/mcp", false, false);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, DANGER_REMOTE_PROXY_DNS);
        assert_eq!(hits[0].detail, "mcp.example.com");
        assert!(!kinds("https://mcp.example.com/mcp", true, false)
            .contains(&DANGER_REMOTE_PROXY_DNS.to_owned()));
    }

    #[test]
    fn loopback_http_and_port_are_flagged() {
        let found = kinds("http://127.0.0.1:8080/mcp", true, false);
        assert_eq!(
            found,
            vec![
                DANGER_REMOTE_HTTP_LOOPBACK,
                DANGER_REMOTE_NON_443,
                DANGER_REMOTE_NO_PROXY
            ]
        );
        assert!(kinds("http://localhost/mcp", false, false)
            .contains(&DANGER_REMOTE_HTTP_LOOPBACK.to_owned()));
    }

    #[test]
    fn private_network_proxy_and_query_are_flagged() {
        assert_eq!(
            kinds("https://mcp.corp.example/mcp", true, true),
            vec![DANGER_REMOTE_PRIVATE_NETWORK, DANGER_REMOTE_NO_PROXY]
        );
        assert!(kinds("https://10.0.0.5/mcp", false, false)
            .contains(&DANGER_REMOTE_PRIVATE_NETWORK.to_owned()));
        let hits = detect_remote("https://mcp.example.com/mcp?key=s3cret&v=1", true, false);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[1].kind, DANGER_REMOTE_URL_QUERY);
        assert!(!hits[1].detail.contains("s3cret"));
    }

    #[test]
    fn invalid_url_yields_nothing() {
        assert!(kinds("not a url", true, true).is_empty());
    }
}
