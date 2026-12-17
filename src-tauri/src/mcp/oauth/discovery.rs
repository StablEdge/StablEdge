//! 发现阶段的纯逻辑：`WWW-Authenticate` 解析、元数据地址推导、元数据校验、scope / resource 选择。
//! 网络请求在 [`super::flow`]。

use super::super::constants_oauth::{
    AUTH_SCHEME_BEARER, PKCE_METHOD_S256, WELL_KNOWN_AUTHORIZATION_SERVER,
    WELL_KNOWN_OPENID_CONFIGURATION, WELL_KNOWN_PROTECTED_RESOURCE,
};
use super::super::types_oauth::McpOAuthConfig;
use crate::security::outbound_mcp::{check_mcp_url, McpOutboundRules};
use serde::Deserialize;
use url::Url;

/// 401 质询里与发现有关的参数。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Challenge {
    pub resource_metadata: Option<String>,
    pub scope: Option<String>,
    pub error: Option<String>,
}

/// RFC 9728 受保护资源元数据（只取用得到的字段）。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ResourceMetadata {
    #[serde(default)]
    pub resource: Option<String>,
    #[serde(default)]
    pub authorization_servers: Vec<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
}

/// RFC 8414 授权服务器元数据（只取用得到的字段）。
#[derive(Debug, Clone, Deserialize)]
pub struct AuthServerMetadata {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    #[serde(default)]
    pub registration_endpoint: Option<String>,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    pub authorization_response_iss_parameter_supported: bool,
}

fn is_ws(b: u8) -> bool {
    b == b' ' || b == b'\t'
}

/// 解析 `WWW-Authenticate`（可能多个质询、逗号分隔），返回 Bearer 质询的参数；没有 Bearer 时 `None`。
pub fn parse_www_authenticate(header: &str) -> Option<Challenge> {
    let s = header.as_bytes();
    let mut i = 0;
    let mut current: Option<String> = None;
    let mut bearer: Option<Challenge> = None;
    while i < s.len() {
        while i < s.len() && (is_ws(s[i]) || s[i] == b',') {
            i += 1;
        }
        let start = i;
        while i < s.len() && !is_ws(s[i]) && !matches!(s[i], b',' | b'=' | b'"') {
            i += 1;
        }
        if start == i {
            i += 1;
            continue;
        }
        let token = &header[start..i];
        let mut j = i;
        while j < s.len() && is_ws(s[j]) {
            j += 1;
        }
        let is_param = current.is_some() && j < s.len() && s[j] == b'=';
        if !is_param {
            current = Some(token.to_ascii_lowercase());
            if current.as_deref() == Some(AUTH_SCHEME_BEARER) && bearer.is_none() {
                bearer = Some(Challenge::default());
            }
            continue;
        }
        i = j + 1;
        while i < s.len() && is_ws(s[i]) {
            i += 1;
        }
        let value = if i < s.len() && s[i] == b'"' {
            i += 1;
            let mut out = Vec::new();
            while i < s.len() && s[i] != b'"' {
                if s[i] == b'\\' && i + 1 < s.len() {
                    i += 1;
                }
                out.push(s[i]);
                i += 1;
            }
            i += 1;
            String::from_utf8_lossy(&out).into_owned()
        } else {
            let begin = i;
            while i < s.len() && s[i] != b',' && !is_ws(s[i]) {
                i += 1;
            }
            header[begin..i].to_owned()
        };
        if current.as_deref() != Some(AUTH_SCHEME_BEARER) {
            continue;
        }
        if let Some(challenge) = bearer.as_mut() {
            let slot = match token.to_ascii_lowercase().as_str() {
                "resource_metadata" => &mut challenge.resource_metadata,
                "scope" => &mut challenge.scope,
                "error" => &mut challenge.error,
                _ => continue,
            };
            if slot.is_none() && !value.is_empty() {
                *slot = Some(value);
            }
        }
    }
    bearer
}

/// `https://h/p/q` + `/.well-known/x` → `https://h/.well-known/x/p/q`（RFC 8414 §3 / RFC 9728 §3.1 的路径插入）。
fn insert_well_known(base: &Url, well_known: &str, keep_path: bool) -> Option<Url> {
    let mut url = base.clone();
    url.set_query(None);
    url.set_fragment(None);
    let path = base.path().trim_end_matches('/');
    let suffix = if keep_path { path } else { "" };
    url.set_path(&format!("{well_known}{suffix}"));
    Some(url)
}

/// 受保护资源元数据候选地址：质询给的地址优先，再按路径插入，最后根路径。
pub fn protected_resource_urls(server: &Url, challenge: Option<&Challenge>) -> Vec<Url> {
    let mut out = Vec::new();
    if let Some(url) = challenge
        .and_then(|c| c.resource_metadata.as_deref())
        .and_then(|raw| Url::parse(raw).ok())
    {
        out.push(url);
    }
    for keep in [true, false] {
        if let Some(url) = insert_well_known(server, WELL_KNOWN_PROTECTED_RESOURCE, keep) {
            if !out.contains(&url) {
                out.push(url);
            }
        }
    }
    out
}

/// 授权服务器元数据候选地址（MCP 规范的顺序）：有路径时依次为 OAuth 路径插入、OIDC 路径插入、
/// OIDC 路径追加；无路径时为 OAuth 根、OIDC 根。
pub fn authorization_server_urls(issuer: &Url) -> Vec<Url> {
    let path = issuer.path().trim_end_matches('/');
    let mut out = Vec::new();
    if path.is_empty() {
        out.extend(insert_well_known(
            issuer,
            WELL_KNOWN_AUTHORIZATION_SERVER,
            false,
        ));
        out.extend(insert_well_known(
            issuer,
            WELL_KNOWN_OPENID_CONFIGURATION,
            false,
        ));
    } else {
        out.extend(insert_well_known(
            issuer,
            WELL_KNOWN_AUTHORIZATION_SERVER,
            true,
        ));
        out.extend(insert_well_known(
            issuer,
            WELL_KNOWN_OPENID_CONFIGURATION,
            true,
        ));
        let mut appended = issuer.clone();
        appended.set_query(None);
        appended.set_fragment(None);
        appended.set_path(&format!("{path}{WELL_KNOWN_OPENID_CONFIGURATION}"));
        out.push(appended);
    }
    out
}

/// 端点 URL 过远程 MCP 同一套出站规则（https；http 只许回环；内网按服务器的开关）；不许带 fragment。
pub fn check_endpoint(raw: &str, rules: &McpOutboundRules) -> Result<Url, &'static str> {
    let url = Url::parse(raw.trim()).map_err(|_| "endpoint is not a URL")?;
    if url.fragment().is_some() {
        return Err("endpoint must not carry a fragment");
    }
    check_mcp_url(&url, rules).map_err(|_| "endpoint is blocked by outbound rules")?;
    Ok(url)
}

fn same_issuer(a: &str, b: &str) -> bool {
    a.trim_end_matches('/') == b.trim_end_matches('/')
}

/// 授权服务器元数据校验：issuer 与请求的一致（RFC 8414 §3.3）、必须声明 S256（MCP 规范）、
/// 端点都过出站规则。
pub fn validate_auth_server(
    meta: &AuthServerMetadata,
    expected_issuer: &str,
    rules: &McpOutboundRules,
) -> Result<(), &'static str> {
    if !same_issuer(&meta.issuer, expected_issuer) {
        return Err("issuer mismatch");
    }
    if !meta
        .code_challenge_methods_supported
        .iter()
        .any(|m| m == PKCE_METHOD_S256)
    {
        return Err("authorization server does not support PKCE S256");
    }
    check_endpoint(&meta.authorization_endpoint, rules)?;
    check_endpoint(&meta.token_endpoint, rules)?;
    for optional in [&meta.registration_endpoint, &meta.revocation_endpoint]
        .into_iter()
        .flatten()
    {
        check_endpoint(optional, rules)?;
    }
    Ok(())
}

/// 受保护资源元数据里的 `resource` 必须与 MCP 服务器同源（防止被引去给别的资源要令牌）。
pub fn validate_resource(meta: &ResourceMetadata, server: &Url) -> Result<(), &'static str> {
    if let Some(resource) = meta.resource.as_deref() {
        let parsed = Url::parse(resource).map_err(|_| "resource is not a URL")?;
        if parsed.origin() != server.origin() {
            return Err("resource origin differs from the MCP server");
        }
    }
    Ok(())
}

/// scope：配置 > 401 质询 > 受保护资源元数据 `scopes_supported`；都没有就不带。
pub fn select_scope(
    config: &McpOAuthConfig,
    challenge: Option<&Challenge>,
    resource: Option<&ResourceMetadata>,
) -> Option<String> {
    if !config.scopes.is_empty() {
        return Some(config.scopes.join(" "));
    }
    if let Some(scope) = challenge.and_then(|c| c.scope.clone()) {
        return Some(scope);
    }
    resource
        .filter(|meta| !meta.scopes_supported.is_empty())
        .map(|meta| meta.scopes_supported.join(" "))
}

/// RFC 8707 `resource`：配置 > 受保护资源元数据 > MCP 服务器 URL（去掉 query / fragment）。
pub fn select_resource(
    config: &McpOAuthConfig,
    resource: Option<&ResourceMetadata>,
    server: &Url,
) -> String {
    if let Some(value) = config.resource.as_deref().filter(|v| !v.trim().is_empty()) {
        return value.trim().to_owned();
    }
    if let Some(value) = resource.and_then(|meta| meta.resource.clone()) {
        return value;
    }
    let mut url = server.clone();
    url.set_query(None);
    url.set_fragment(None);
    url.to_string()
}

#[cfg(test)]
#[path = "discovery_tests.rs"]
mod tests;
