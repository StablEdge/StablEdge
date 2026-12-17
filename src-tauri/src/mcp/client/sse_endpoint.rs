//! 旧 HTTP+SSE 的 `endpoint` 事件 → POST 地址：相对 SSE URL 解析，必须同源，并重新过 MCP 出站档案。
//! 跨源会把自定义鉴权头带到别的主机，一律拒绝。

use crate::security::outbound_mcp::{check_mcp_url, McpOutboundRules};

/// endpoint 被拒的原因（进错误文本，不含 URL）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndpointRejection {
    Invalid,
    CrossOrigin,
    Blocked,
}

impl std::fmt::Display for EndpointRejection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            Self::Invalid => "endpoint event is not a valid URL",
            Self::CrossOrigin => "endpoint event points to a different origin",
            Self::Blocked => "endpoint event points to an address that is not allowed",
        };
        f.write_str(text)
    }
}

impl std::error::Error for EndpointRejection {}

/// `sse_url` 是 GET 实际落到的地址（重定向后）；fragment 去掉。
pub fn resolve_endpoint(
    sse_url: &url::Url,
    raw: &str,
    rules: &McpOutboundRules,
) -> Result<url::Url, EndpointRejection> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(EndpointRejection::Invalid);
    }
    let mut endpoint = sse_url
        .join(trimmed)
        .map_err(|_| EndpointRejection::Invalid)?;
    endpoint.set_fragment(None);
    if endpoint.origin() != sse_url.origin() {
        return Err(EndpointRejection::CrossOrigin);
    }
    check_mcp_url(&endpoint, rules).map_err(|_| EndpointRejection::Blocked)?;
    Ok(endpoint)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> url::Url {
        url::Url::parse("https://mcp.example.com/v1/sse?key=1").unwrap()
    }

    fn rules() -> McpOutboundRules {
        McpOutboundRules::new(false)
    }

    #[test]
    fn relative_and_absolute_same_origin_endpoints_resolve() {
        let rel = resolve_endpoint(&base(), "/messages?session=abc", &rules()).unwrap();
        assert_eq!(rel.as_str(), "https://mcp.example.com/messages?session=abc");
        let sibling = resolve_endpoint(&base(), "messages?s=1#frag", &rules()).unwrap();
        assert_eq!(sibling.as_str(), "https://mcp.example.com/v1/messages?s=1");
        let abs = resolve_endpoint(&base(), " https://mcp.example.com/m?s=2 ", &rules()).unwrap();
        assert_eq!(abs.as_str(), "https://mcp.example.com/m?s=2");
    }

    #[test]
    fn cross_origin_endpoints_are_rejected() {
        for raw in [
            "https://evil.example.com/messages",
            "//evil.example.com/messages",
            "http://mcp.example.com/messages",
            "https://mcp.example.com:8443/messages",
        ] {
            assert_eq!(
                resolve_endpoint(&base(), raw, &rules()),
                Err(EndpointRejection::CrossOrigin),
                "{raw}"
            );
        }
    }

    #[test]
    fn endpoints_blocked_by_the_outbound_profile_are_rejected() {
        let mut strict = rules();
        strict.allow_http_loopback = false;
        let loopback = url::Url::parse("http://127.0.0.1:8080/sse").unwrap();
        assert_eq!(
            resolve_endpoint(&loopback, "/messages", &strict),
            Err(EndpointRejection::Blocked)
        );
        let with_user = resolve_endpoint(&base(), "https://u:p@mcp.example.com/m", &rules());
        assert_eq!(with_user, Err(EndpointRejection::Blocked));
    }

    #[test]
    fn empty_or_unparsable_endpoints_are_invalid() {
        assert_eq!(
            resolve_endpoint(&base(), "  ", &rules()),
            Err(EndpointRejection::Invalid)
        );
        assert_eq!(
            resolve_endpoint(&base(), "https://[::1", &rules()),
            Err(EndpointRejection::Invalid)
        );
    }

    #[test]
    fn rejection_text_omits_the_url() {
        let text = EndpointRejection::CrossOrigin.to_string();
        assert!(!text.contains("example"));
    }
}
