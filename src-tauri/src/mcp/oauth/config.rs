//! 配置里 `oauth` 字段的校验（保存 / 导入 / 启动前都走 `validate_draft`）。

use super::super::config::remote::is_remote_transport;
use super::super::constants_credentials::AUTHORIZATION_HEADER;
use super::super::constants_oauth::{OAUTH_SCOPES_MAX, OAUTH_SCOPE_MAX_LEN};
use super::super::types::McpServerDraft;

/// scope-token（RFC 6749 §3.3）：可见 ASCII，排除空格、`"`、`\`。
fn is_scope_token(scope: &str) -> bool {
    !scope.is_empty()
        && scope.len() <= OAUTH_SCOPE_MAX_LEN
        && scope
            .bytes()
            .all(|b| (0x21..=0x7e).contains(&b) && b != b'"' && b != b'\\')
}

pub fn validate_oauth(draft: &McpServerDraft) -> Result<(), String> {
    let Some(oauth) = draft.oauth.as_ref() else {
        return Ok(());
    };
    if !is_remote_transport(&draft.transport) {
        return Err("oauth is only available for remote MCP servers".into());
    }
    if draft
        .headers
        .keys()
        .any(|name| name.trim().eq_ignore_ascii_case(AUTHORIZATION_HEADER))
    {
        return Err("an OAuth server must not also set an Authorization header".into());
    }
    if oauth.scopes.len() > OAUTH_SCOPES_MAX {
        return Err("too many oauth scopes".into());
    }
    if let Some(bad) = oauth.scopes.iter().find(|s| !is_scope_token(s)) {
        return Err(format!("oauth scope `{}` is invalid", bad.escape_debug()));
    }
    if let Some(resource) = oauth.resource.as_deref() {
        let parsed = url::Url::parse(resource.trim())
            .map_err(|_| "oauth resource must be an absolute URL".to_owned())?;
        if parsed.scheme() != "https" && parsed.scheme() != "http" {
            return Err("oauth resource must be an http(s) URL".into());
        }
        if parsed.fragment().is_some() {
            return Err("oauth resource must not carry a fragment".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::types_oauth::McpOAuthConfig;

    fn remote() -> McpServerDraft {
        let mut draft = McpServerDraft::named("docs");
        draft.transport = "http".into();
        draft.url = Some("https://mcp.example.com/mcp".into());
        draft.oauth = Some(McpOAuthConfig::default());
        draft
    }

    #[test]
    fn oauth_needs_a_remote_transport_and_no_static_authorization() {
        assert!(validate_oauth(&remote()).is_ok());
        let mut stdio = remote();
        stdio.transport = "stdio".into();
        assert!(validate_oauth(&stdio).is_err());
        let mut both = remote();
        both.headers.insert(
            "Authorization".into(),
            "${secret:mcp/docs/header:authorization}".into(),
        );
        assert!(validate_oauth(&both).is_err());
        let mut none = remote();
        none.oauth = None;
        none.transport = "stdio".into();
        assert!(validate_oauth(&none).is_ok());
    }

    #[test]
    fn scopes_and_resource_are_checked() {
        let mut draft = remote();
        let oauth = draft.oauth.as_mut().unwrap();
        oauth.scopes = vec!["read".into(), "issues:write".into()];
        oauth.resource = Some("https://mcp.example.com/mcp".into());
        assert!(validate_oauth(&draft).is_ok());
        for bad in ["", "a b", "quo\"te", "back\\slash", "\u{4e2d}"] {
            let mut draft = remote();
            draft.oauth.as_mut().unwrap().scopes = vec![bad.into()];
            assert!(validate_oauth(&draft).is_err(), "{bad:?}");
        }
        for bad in ["not a url", "ftp://x.example/", "https://x.example/#frag"] {
            let mut draft = remote();
            draft.oauth.as_mut().unwrap().resource = Some(bad.into());
            assert!(validate_oauth(&draft).is_err(), "{bad}");
        }
    }
}
