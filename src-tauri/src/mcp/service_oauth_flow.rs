//! OAuth 登录拆成两段（方案 C O1，对齐稿 v2 §9.5）：
//!
//! - [`McpService::prepare_login`]：发现 → 动态注册 → 开回调监听 → 拼授权页（不开浏览器）；
//! - [`McpService::await_login`]：等浏览器回调或终端粘回来的地址 → 换令牌 → 写钥匙串。
//!
//! 设置页的 `oauth_login` 在两段之间开系统浏览器（开不了照旧报错），终端桥（`oauth::service`）
//! 在两段之间把授权页交给 tui。两段都在同一个 `begin_login` 的取消句柄下跑。

use super::client::remote_plan::oauth_plan;
use super::codes::McpResult;
use super::constants_oauth::OAUTH_CALLBACK_TIMEOUT;
use super::oauth::authorize::{build_authorize_url, AuthorizeRequest};
use super::oauth::failed;
use super::oauth::flow::{self, CodeExchange, Discovered};
use super::oauth::http::OAuthHttp;
use super::oauth::loopback::{Expect, Loopback};
use super::oauth::pkce::{new_state, Pkce};
use super::oauth::tokens::StoredClient;
use super::service::McpService;
use super::service_oauth::issued_token;
use super::service_oauth_token::OAuthVault;
use super::types::McpServerRecord;
use crate::security::outbound_mcp::McpOutboundRules;
use std::future::Future;
use url::Url;

/// 授权页已拼好、回调监听已开，等回调。state、PKCE verifier 只在这里，不出宿主。
pub(super) struct PreparedLogin {
    loopback: Loopback,
    pub redirect_uri: String,
    pub authorize_url: Url,
    pub state: String,
    pkce: Pkce,
    pub discovered: Discovered,
    auth_http: OAuthHttp,
    client_id: String,
    client_secret: Option<String>,
}

impl PreparedLogin {
    /// 回调要核对的 `iss`：授权服务器声明了支持就必须带。
    pub fn iss_required(&self) -> bool {
        self.discovered
            .auth
            .authorization_response_iss_parameter_supported
    }
}

impl McpService {
    /// 第一段：发现、注册、开监听、拼授权页。
    pub(super) async fn prepare_login(&self, record: &McpServerRecord) -> McpResult<PreparedLogin> {
        let config = record.draft.oauth.clone().unwrap_or_default();
        let resource_plan = oauth_plan(&record.draft, true)?;
        let resource_http = OAuthHttp::new(&resource_plan)?;
        let auth_http = OAuthHttp::new(&oauth_plan(&record.draft, false)?)?;
        let rules = McpOutboundRules::new(record.draft.allow_private_network);
        let discovered = flow::discover(
            &resource_http,
            &auth_http,
            &resource_plan.url,
            resource_plan.legacy_sse,
            &config,
            &rules,
        )
        .await?;
        let loopback = Loopback::bind().await?;
        let redirect_uri = loopback.redirect_uri.clone();
        let (client_id, client_secret) =
            flow::register(&auth_http, &discovered, &redirect_uri).await?;
        let pkce = Pkce::generate();
        let state = new_state();
        let endpoint = Url::parse(&discovered.auth.authorization_endpoint)
            .map_err(|_| failed("authorize", "endpoint is not a URL"))?;
        let authorize_url = build_authorize_url(&AuthorizeRequest {
            endpoint: &endpoint,
            client_id: &client_id,
            redirect_uri: &redirect_uri,
            state: &state,
            code_challenge: &pkce.challenge,
            resource: &discovered.resource,
            scope: discovered.scope.as_deref(),
        });
        Ok(PreparedLogin {
            loopback,
            redirect_uri,
            authorize_url,
            state,
            pkce,
            discovered,
            auth_http,
            client_id,
            client_secret,
        })
    }

    /// 第二段：等回调（`manual` 给出终端粘回来的整条地址；图形版给 `pending`）→ 换令牌 → 存。
    pub(super) async fn await_login<F>(
        &self,
        vault: &OAuthVault,
        server_id: &str,
        prepared: PreparedLogin,
        manual: F,
    ) -> McpResult<()>
    where
        F: Future<Output = Option<String>>,
    {
        let iss_required = prepared.iss_required();
        let PreparedLogin {
            loopback,
            redirect_uri,
            state,
            pkce,
            discovered,
            auth_http,
            client_id,
            client_secret,
            ..
        } = prepared;
        let expect = Expect {
            state: &state,
            issuer: &discovered.issuer,
            iss_required,
        };
        let code = loopback
            .wait_or(&expect, OAUTH_CALLBACK_TIMEOUT, manual)
            .await?;
        let response = flow::exchange_code(
            &auth_http,
            &CodeExchange {
                token_endpoint: &discovered.auth.token_endpoint,
                code: &code,
                verifier: &pkce.verifier,
                redirect_uri: &redirect_uri,
                client_id: &client_id,
                client_secret: client_secret.as_deref(),
                resource: &discovered.resource,
            },
        )
        .await?;
        if self.account_scope.snapshot() != vault.scope {
            return Err(failed("token", "the account changed during sign-in"));
        }
        let now = super::now_ms();
        let client = StoredClient {
            client_id,
            client_secret,
            redirect_uri,
            issuer: discovered.issuer.clone(),
            registered_at_ms: now,
        };
        let token = issued_token(response, &discovered, &client, now);
        vault.save_client(server_id, &client).await?;
        vault.save_token(server_id, &token).await
    }
}
