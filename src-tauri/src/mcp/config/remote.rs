//! 远程（Streamable HTTP / 旧 HTTP+SSE）草稿校验（§8.3）：URL 过出站档案、请求头名合法且不占保留名、
//! 请求头值只能是变量引用（明文值必须先进钥匙串）。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_URL_BLOCKED};
use super::super::constants_remote::RESERVED_HEADER_NAMES;
use super::super::constants_text::{TRANSPORT_HTTP, TRANSPORT_SSE, VAR_OPEN};
use super::super::secrets::is_header_name;
use super::super::types::McpServerDraft;
use crate::security::outbound_mcp::{validate_mcp_url, McpOutboundRules};
use crate::security::outbound_url::OutboundUrlError;

/// 远程传输：Streamable HTTP（`http`）与旧 HTTP+SSE（`sse`）。两者共用 URL / 请求头校验与出站规则。
pub fn is_remote_transport(transport: &str) -> bool {
    transport == TRANSPORT_HTTP || transport == TRANSPORT_SSE
}

/// 草稿的出站规则（MCP 档案 + 按服务器的内网开关）。
pub fn rules_of(draft: &McpServerDraft) -> McpOutboundRules {
    McpOutboundRules::new(draft.allow_private_network)
}

/// URL 不能含变量（指纹与确认卡必须看到真实目标）；违反出站规则报 `LOCAL_MCP_URL_BLOCKED`。
pub fn check_url(draft: &McpServerDraft) -> McpResult<url::Url> {
    let raw = draft.url.as_deref().map(str::trim).unwrap_or_default();
    if raw.is_empty() {
        return Err(McpError::config("remote server needs a url"));
    }
    if raw.contains(VAR_OPEN) {
        return Err(McpError::config("url must not contain variables"));
    }
    validate_mcp_url(raw, &rules_of(draft)).map_err(|error| {
        let reason = match error {
            OutboundUrlError::Invalid => "url is invalid or carries user info",
            OutboundUrlError::Insecure => {
                "url is not allowed: use https, or http only for 127.0.0.1 / [::1] / localhost; private-network hosts need \"allow private network\""
            }
        };
        McpError::new(LOCAL_MCP_URL_BLOCKED, reason)
    })
}

pub fn validate_remote(draft: &McpServerDraft) -> McpResult<()> {
    check_url(draft)?;
    let mut seen = std::collections::HashSet::new();
    for (name, value) in &draft.headers {
        let lower = name.trim().to_ascii_lowercase();
        if !is_header_name(&lower) {
            return Err(McpError::config(format!(
                "`{name}` is not a valid header name"
            )));
        }
        if RESERVED_HEADER_NAMES.contains(&lower.as_str()) {
            return Err(McpError::config(format!(
                "header `{name}` is managed by the transport"
            )));
        }
        if !seen.insert(lower) {
            return Err(McpError::config(format!("header `{name}` appears twice")));
        }
        if !value.is_empty() && !value.contains(VAR_OPEN) {
            return Err(McpError::config(format!(
                "header `{name}` value must be stored as a secret"
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft(url: &str) -> McpServerDraft {
        let mut draft = McpServerDraft::named("api");
        draft.transport = "http".into();
        draft.url = Some(url.into());
        draft
    }

    #[test]
    fn urls_follow_the_mcp_profile() {
        assert!(validate_remote(&draft("https://mcp.example.com/mcp")).is_ok());
        assert!(validate_remote(&draft("http://127.0.0.1:8931/mcp")).is_ok());
        let blocked = validate_remote(&draft("https://10.0.0.2/mcp")).unwrap_err();
        assert_eq!(blocked.code, LOCAL_MCP_URL_BLOCKED);
        let mut lan = draft("https://10.0.0.2/mcp");
        lan.allow_private_network = true;
        assert!(validate_remote(&lan).is_ok());
        assert!(validate_remote(&draft("https://u:p@example.com/")).is_err());
        assert!(validate_remote(&draft("https://${HOST}/mcp")).is_err());
    }

    #[test]
    fn sse_drafts_share_the_remote_checks() {
        assert!(is_remote_transport("http") && is_remote_transport("sse"));
        assert!(!is_remote_transport("stdio"));
        let mut sse = draft("https://10.0.0.2/sse");
        sse.transport = TRANSPORT_SSE.into();
        assert_eq!(
            validate_remote(&sse).unwrap_err().code,
            LOCAL_MCP_URL_BLOCKED
        );
    }

    #[test]
    fn headers_need_secret_values_and_free_names() {
        let mut ok = draft("https://mcp.example.com/mcp");
        ok.headers.insert(
            "Authorization".into(),
            "${secret:mcp/api/header:authorization}".into(),
        );
        assert!(validate_remote(&ok).is_ok());
        let mut plain = ok.clone();
        plain.headers.insert("X-Key".into(), "abc".into());
        assert!(validate_remote(&plain).is_err());
        let mut reserved = ok.clone();
        reserved
            .headers
            .insert("Mcp-Session-Id".into(), "${secret:x}".into());
        assert!(validate_remote(&reserved).is_err());
        let mut dup = ok;
        dup.headers
            .insert("authorization".into(), "${secret:y}".into());
        assert!(validate_remote(&dup).is_err());
    }
}
