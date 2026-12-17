//! 授权请求地址（OAuth 2.1 授权码 + PKCE S256 + RFC 8707 `resource` + `state`）。

use super::super::constants_oauth::{PKCE_METHOD_S256, RESPONSE_TYPE_CODE};
use url::Url;

/// 拼授权地址需要的全部参数（都是公开值；verifier 不在这里）。
pub struct AuthorizeRequest<'a> {
    pub endpoint: &'a Url,
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub code_challenge: &'a str,
    pub resource: &'a str,
    pub scope: Option<&'a str>,
}

/// 在授权端点原有查询参数之后追加；同名参数先去掉，防止端点自带的值与我们的冲突。
pub fn build_authorize_url(request: &AuthorizeRequest<'_>) -> Url {
    const OWNED: &[&str] = &[
        "response_type",
        "client_id",
        "redirect_uri",
        "state",
        "code_challenge",
        "code_challenge_method",
        "resource",
        "scope",
    ];
    let mut url = request.endpoint.clone();
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| !OWNED.contains(&key.as_ref()))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    url.set_query(None);
    {
        let mut query = url.query_pairs_mut();
        for (key, value) in &kept {
            query.append_pair(key, value);
        }
        query
            .append_pair("response_type", RESPONSE_TYPE_CODE)
            .append_pair("client_id", request.client_id)
            .append_pair("redirect_uri", request.redirect_uri)
            .append_pair("state", request.state)
            .append_pair("code_challenge", request.code_challenge)
            .append_pair("code_challenge_method", PKCE_METHOD_S256)
            .append_pair("resource", request.resource);
        if let Some(scope) = request.scope.filter(|s| !s.is_empty()) {
            query.append_pair("scope", scope);
        }
    }
    url
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn authorize_url_carries_pkce_state_and_resource() {
        let endpoint =
            Url::parse("https://auth.example.com/authorize?tenant=t1&state=evil").unwrap();
        let url = build_authorize_url(&AuthorizeRequest {
            endpoint: &endpoint,
            client_id: "client-1",
            redirect_uri: "http://127.0.0.1:53111/callback",
            state: "st-123",
            code_challenge: "ch-456",
            resource: "https://mcp.example.com/mcp",
            scope: Some("read write"),
        });
        let pairs: HashMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(pairs["tenant"], "t1");
        assert_eq!(pairs["state"], "st-123");
        assert_eq!(pairs["response_type"], "code");
        assert_eq!(pairs["code_challenge_method"], "S256");
        assert_eq!(pairs["code_challenge"], "ch-456");
        assert_eq!(pairs["resource"], "https://mcp.example.com/mcp");
        assert_eq!(pairs["redirect_uri"], "http://127.0.0.1:53111/callback");
        assert_eq!(pairs["scope"], "read write");
        assert_eq!(url.query_pairs().filter(|(k, _)| k == "state").count(), 1);
        assert_eq!(url.host_str(), Some("auth.example.com"));
    }

    #[test]
    fn empty_scope_is_omitted() {
        let endpoint = Url::parse("https://auth.example.com/authorize").unwrap();
        let url = build_authorize_url(&AuthorizeRequest {
            endpoint: &endpoint,
            client_id: "c",
            redirect_uri: "http://127.0.0.1:1/callback",
            state: "s",
            code_challenge: "x",
            resource: "https://m.example/",
            scope: Some(""),
        });
        assert!(!url.query_pairs().any(|(k, _)| k == "scope"));
    }
}
