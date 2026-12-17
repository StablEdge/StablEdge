//! 协议步骤（不碰钥匙串、不碰服务状态）：发现 → 动态注册 → 换令牌；刷新；吊销。
//! 编排（打开浏览器、等回调、写钥匙串、改运行态）在 `service_oauth`。

use super::super::codes::{McpResult, LOCAL_MCP_URL_BLOCKED};
use super::super::constants_oauth::{
    GRANT_AUTHORIZATION_CODE, GRANT_REFRESH_TOKEN, OAUTH_CLIENT_NAME, RESPONSE_TYPE_CODE,
    TOKEN_AUTH_METHOD_NONE,
};
use super::super::types_oauth::McpOAuthConfig;
use super::discovery::{
    authorization_server_urls, protected_resource_urls, select_resource, select_scope,
    validate_auth_server, validate_resource, AuthServerMetadata, ResourceMetadata,
};
use super::failed;
use super::http::OAuthHttp;
use super::tokens::{
    parse_registration, parse_token_response, StoredToken, TokenOutcome, TokenResponse,
};
use crate::security::outbound_mcp::McpOutboundRules;
use url::Url;

/// 发现结果：授权服务器元数据 + 本次要用的 resource / scope。
#[derive(Debug, Clone)]
pub struct Discovered {
    pub auth: AuthServerMetadata,
    pub issuer: String,
    pub resource: String,
    pub scope: Option<String>,
}

/// MCP 授权规范的发现：探测 401 质询 → 受保护资源元数据 → 授权服务器元数据。
/// 服务器不提供受保护资源元数据时（旧版规范的服务器），按 MCP 服务器自身的源找授权服务器元数据。
pub async fn discover(
    resource_http: &OAuthHttp,
    auth_http: &OAuthHttp,
    server: &Url,
    legacy_sse: bool,
    config: &McpOAuthConfig,
    rules: &McpOutboundRules,
) -> McpResult<Discovered> {
    let challenge = resource_http.probe_challenge(server, legacy_sse).await?;
    let mut resource_meta: Option<ResourceMetadata> = None;
    for url in protected_resource_urls(server, challenge.as_ref()) {
        if let Ok(Some(meta)) = resource_http
            .get_json::<ResourceMetadata>("discovery", &url)
            .await
        {
            resource_meta = Some(meta);
            break;
        }
    }
    if let Some(meta) = &resource_meta {
        validate_resource(meta, server).map_err(|e| failed("discovery", e))?;
    }
    let issuers = match &resource_meta {
        Some(meta) if !meta.authorization_servers.is_empty() => meta.authorization_servers.clone(),
        _ => vec![server.origin().ascii_serialization()],
    };
    for issuer in &issuers {
        let Ok(issuer_url) = Url::parse(issuer) else {
            continue;
        };
        for url in authorization_server_urls(&issuer_url) {
            let Ok(Some(meta)) = auth_http
                .get_json::<AuthServerMetadata>("discovery", &url)
                .await
            else {
                continue;
            };
            validate_auth_server(&meta, issuer, rules).map_err(|e| failed("discovery", e))?;
            return Ok(Discovered {
                issuer: meta.issuer.clone(),
                resource: select_resource(config, resource_meta.as_ref(), server),
                scope: select_scope(config, challenge.as_ref(), resource_meta.as_ref()),
                auth: meta,
            });
        }
    }
    Err(failed(
        "discovery",
        "no authorization server metadata found",
    ))
}

fn endpoint(raw: &str, step: &str) -> McpResult<Url> {
    Url::parse(raw).map_err(|_| failed(step, "endpoint is not a URL"))
}

/// 动态客户端注册（RFC 7591），公共客户端，按本次回调地址注册。
pub async fn register(
    http: &OAuthHttp,
    discovered: &Discovered,
    redirect_uri: &str,
) -> McpResult<(String, Option<String>)> {
    let Some(raw) = discovered.auth.registration_endpoint.as_deref() else {
        return Err(failed(
            "register",
            "authorization server does not support dynamic client registration",
        ));
    };
    let mut body = serde_json::json!({
        "client_name": OAUTH_CLIENT_NAME,
        "redirect_uris": [redirect_uri],
        "grant_types": [GRANT_AUTHORIZATION_CODE, GRANT_REFRESH_TOKEN],
        "response_types": [RESPONSE_TYPE_CODE],
        "token_endpoint_auth_method": TOKEN_AUTH_METHOD_NONE,
    });
    if let Some(scope) = discovered.scope.as_deref() {
        body["scope"] = serde_json::Value::from(scope);
    }
    let reply = http
        .post_json("register", &endpoint(raw, "register")?, &body)
        .await?;
    parse_registration(reply.status, &reply.body).map_err(|code| failed("register", code))
}

/// 授权码换令牌需要的参数（verifier 只在这一步出现）。
pub struct CodeExchange<'a> {
    pub token_endpoint: &'a str,
    pub code: &'a str,
    pub verifier: &'a str,
    pub redirect_uri: &'a str,
    pub client_id: &'a str,
    pub client_secret: Option<&'a str>,
    pub resource: &'a str,
}

pub async fn exchange_code(http: &OAuthHttp, req: &CodeExchange<'_>) -> McpResult<TokenResponse> {
    let pairs = [
        ("grant_type", GRANT_AUTHORIZATION_CODE),
        ("code", req.code),
        ("redirect_uri", req.redirect_uri),
        ("client_id", req.client_id),
        ("code_verifier", req.verifier),
        ("resource", req.resource),
        ("client_secret", req.client_secret.unwrap_or_default()),
    ];
    let reply = http
        .post_form("token", &endpoint(req.token_endpoint, "token")?, &pairs)
        .await?;
    match parse_token_response(reply.status, &reply.body) {
        TokenOutcome::Token(token) => Ok(token),
        TokenOutcome::Rejected { code } => Err(failed("token", code)),
        TokenOutcome::Unavailable => Err(failed("token", "authorization server unavailable")),
        TokenOutcome::Malformed => Err(failed("token", "malformed token response")),
    }
}

/// 刷新结果分类，决定「标需要登录」还是「下次再试」。
#[derive(Debug, PartialEq, Eq)]
pub enum RefreshOutcome {
    Refreshed(TokenResponse),
    /// 授权服务器拒绝（`invalid_grant` / `invalid_client` …）：进「需要重新连接」，不再重试。
    Rejected(String),
    /// 有响应但暂时不可用（5xx、响应格式不对、端点被出站规则拦）：令牌不动。
    Transient,
    /// 请求发出后没拿到响应：服务器可能已轮换 refresh token。
    Lost,
}

pub async fn refresh(http: &OAuthHttp, token: &StoredToken) -> RefreshOutcome {
    let Some(refresh_token) = token.refresh_token.as_deref() else {
        return RefreshOutcome::Rejected("no_refresh_token".into());
    };
    let Ok(url) = endpoint(&token.token_endpoint, "refresh") else {
        return RefreshOutcome::Transient;
    };
    let pairs = [
        ("grant_type", GRANT_REFRESH_TOKEN),
        ("refresh_token", refresh_token),
        ("client_id", token.client_id.as_str()),
        ("resource", token.resource.as_str()),
        (
            "client_secret",
            token.client_secret.as_deref().unwrap_or_default(),
        ),
    ];
    match http.post_form("refresh", &url, &pairs).await {
        Err(error) if error.code == LOCAL_MCP_URL_BLOCKED => RefreshOutcome::Transient,
        Err(_) => RefreshOutcome::Lost,
        Ok(reply) => match parse_token_response(reply.status, &reply.body) {
            TokenOutcome::Token(response) => RefreshOutcome::Refreshed(response),
            TokenOutcome::Rejected { code } => RefreshOutcome::Rejected(code),
            TokenOutcome::Unavailable | TokenOutcome::Malformed => RefreshOutcome::Transient,
        },
    }
}

/// 登出时吊销（RFC 7009），尽力而为：失败只记状态码，不影响删除本地令牌。
pub async fn revoke(http: &OAuthHttp, token: &StoredToken) {
    let Some(Ok(url)) = token
        .revocation_endpoint
        .as_deref()
        .map(|raw| endpoint(raw, "revoke"))
    else {
        return;
    };
    let (value, hint) = match token.refresh_token.as_deref() {
        Some(refresh) => (refresh, "refresh_token"),
        None => (token.access_token.as_str(), "access_token"),
    };
    let pairs = [
        ("token", value),
        ("token_type_hint", hint),
        ("client_id", token.client_id.as_str()),
        (
            "client_secret",
            token.client_secret.as_deref().unwrap_or_default(),
        ),
    ];
    match http.post_form("revoke", &url, &pairs).await {
        Ok(reply) => tracing::info!(status = reply.status, "mcp oauth token revoked"),
        Err(error) => tracing::warn!(code = error.code, "mcp oauth revocation failed"),
    }
}
