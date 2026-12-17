//! 设置页的 OAuth 登录 / 登出 / 状态（§A7）。
//!
//! 登录：发现 → 动态注册 → PKCE + state → 系统浏览器打开授权页 → 本机回调（10 分钟）→ 换令牌 →
//! 写钥匙串（先注册信息、再令牌）→ 重置运行态（清 `needs_auth`，下次调用按新令牌连）。
//! 同一服务器再点登录会中止上一次（回调监听随之关闭）；账号切换（`stop_all`）中止全部。
//! 钥匙串读写用发起时的账号快照；换令牌回来时账号已变就丢弃结果，不写进任何一个账号。
//!
//! 登录只要求企业策略放行，不要求已信任：信任确认卡在启用时走，登录本身不启动连接。
//! 登录流程本身分两段（`service_oauth_flow`），终端桥（`oauth::service`）也走这两段。

use super::client::remote_plan::oauth_plan;
use super::codes::{McpError, McpResult, LOCAL_MCP_POLICY_BLOCKED};
use super::config::store;
use super::oauth::failed;
use super::oauth::flow::{self, Discovered};
use super::oauth::http::OAuthHttp;
use super::oauth::tokens::{StoredClient, StoredToken, TokenResponse};
use super::policy::{self, LaunchFacts};
use super::service::McpService;
use super::service_oauth_token::{is_oauth, OAuthVault};
use super::types::McpServerRecord;
use super::types_oauth::McpOAuthStatus;
use futures_util::future::Abortable;

const MS_PER_SEC: i64 = 1000;

fn not_oauth() -> McpError {
    McpError::config("this MCP server is not a remote server that declares OAuth sign-in")
}

/// 换令牌成功后要存的一组令牌（scope 服务器没回时用本次请求的）。
pub(super) fn issued_token(
    response: TokenResponse,
    discovered: &Discovered,
    client: &StoredClient,
    now_ms: i64,
) -> StoredToken {
    StoredToken {
        access_token: response.access_token,
        refresh_token: response.refresh_token,
        expires_at_ms: response
            .expires_in_sec
            .map(|sec| now_ms.saturating_add(sec.saturating_mul(MS_PER_SEC))),
        scope: response.scope.or_else(|| discovered.scope.clone()),
        token_endpoint: discovered.auth.token_endpoint.clone(),
        revocation_endpoint: discovered.auth.revocation_endpoint.clone(),
        resource: discovered.resource.clone(),
        client_id: client.client_id.clone(),
        client_secret: client.client_secret.clone(),
        issuer: discovered.issuer.clone(),
        obtained_at_ms: now_ms,
        refresh_lost_at_ms: None,
    }
}

impl McpService {
    /// 读配置并做策略检查（远程服务器的 URL / 档位规则）；不是 OAuth 服务器时配置错误。
    pub(super) async fn oauth_record(&self, server_id: &str) -> McpResult<McpServerRecord> {
        let id = server_id.to_owned();
        let record = self
            .db(move |conn| {
                let record = store::require(conn, &id)?;
                let policy = policy::load(conn)?;
                let facts = LaunchFacts {
                    transport: &record.draft.transport,
                    tier: &record.draft.tier,
                    command: "",
                    resolved: None,
                    args: &[],
                    url: record.draft.url.as_deref(),
                };
                if let Err(rule) = policy.check_server(&facts) {
                    return Err(McpError::new(
                        LOCAL_MCP_POLICY_BLOCKED,
                        format!(
                            "MCP server `{}` is blocked by organization policy ({rule})",
                            record.draft.name
                        ),
                    ));
                }
                Ok(record)
            })
            .await?;
        if !is_oauth(&record) {
            return Err(not_oauth());
        }
        Ok(record)
    }

    /// 设置页「登录 / 重新授权」：走完整授权流程，成功后返回新状态。
    pub async fn oauth_login(&self, server_id: &str) -> McpResult<McpOAuthStatus> {
        let vault = self.oauth_vault();
        let record = self.oauth_record(server_id).await?;
        let (seq, registration) = self.oauth.begin_login(server_id);
        let outcome = Abortable::new(self.login_flow(&vault, &record), registration).await;
        self.oauth.end_login(server_id, seq);
        match outcome {
            Ok(result) => result?,
            Err(_aborted) => return Err(failed("authorize", "sign-in was cancelled")),
        }
        tracing::info!(server_id, "mcp oauth sign-in completed");
        // 清掉 needs_auth / 故障 / 退避，关掉旧令牌的连接；下次调用按新令牌连。
        self.stop(server_id, true).await;
        self.oauth_status(server_id).await
    }

    async fn login_flow(&self, vault: &OAuthVault, record: &McpServerRecord) -> McpResult<()> {
        let prepared = self.prepare_login(record).await?;
        crate::security::open_url(&prepared.authorize_url)
            .map_err(|_| failed("authorize", "cannot open the system browser"))?;
        tracing::info!(server_id = %record.id, "mcp oauth waiting for the browser callback");
        self.await_login(vault, &record.id, prepared, std::future::pending())
            .await
    }

    /// 设置页「登出」：中止进行中的登录 → 尽力吊销 → 删令牌与注册信息 → 关连接、标需要登录。
    pub async fn oauth_logout(&self, server_id: &str) -> McpResult<McpOAuthStatus> {
        self.oauth.abort_login(server_id);
        let vault = self.oauth_vault();
        let id = server_id.to_owned();
        let record = self.db(move |conn| store::require(conn, &id)).await?;
        {
            // 拿刷新锁：登出期间不会有刷新把新令牌写回来。
            let _guard = self.oauth.refresh.lock(server_id).await;
            match vault.load_token(server_id).await {
                Ok(Some(token)) => {
                    let http =
                        oauth_plan(&record.draft, false).and_then(|plan| OAuthHttp::new(&plan));
                    match http {
                        Ok(http) => flow::revoke(&http, &token).await,
                        Err(error) => {
                            tracing::warn!(
                                server_id,
                                code = error.code,
                                "mcp oauth revocation skipped"
                            )
                        }
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(
                        server_id,
                        code = error.code,
                        "mcp oauth token unreadable at sign-out"
                    )
                }
            }
            vault.clear(server_id).await?;
        }
        self.oauth.refresh.forget(server_id);
        self.stop(server_id, true).await;
        if is_oauth(&record) {
            self.mark_needs_auth(server_id);
        }
        tracing::info!(server_id, "mcp oauth signed out");
        self.oauth_status(server_id).await
    }

    /// 设置页状态（不建运行态条目、不联网、不带令牌值）。
    pub async fn oauth_status(&self, server_id: &str) -> McpResult<McpOAuthStatus> {
        let id = server_id.to_owned();
        let record = self.db(move |conn| store::require(conn, &id)).await?;
        let vault = self.oauth_vault();
        let token = vault.load_token(server_id).await?;
        let client = vault.load_client(server_id).await?;
        let needs_auth = self
            .runtimes
            .lock()
            .expect("mcp runtimes lock poisoned")
            .get(server_id)
            .is_some_and(|rt| rt.needs_auth);
        Ok(McpOAuthStatus {
            configured: is_oauth(&record),
            signed_in: token.is_some(),
            needs_auth,
            expires_at_ms: token.as_ref().and_then(|t| t.expires_at_ms),
            scope: token.and_then(|t| t.scope),
            registered_at_ms: client.map(|c| c.registered_at_ms),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::oauth::discovery::AuthServerMetadata;
    use super::*;

    fn discovered(scope: Option<&str>) -> Discovered {
        Discovered {
            auth: AuthServerMetadata {
                issuer: "https://auth.example.com".into(),
                authorization_endpoint: "https://auth.example.com/authorize".into(),
                token_endpoint: "https://auth.example.com/token".into(),
                registration_endpoint: None,
                revocation_endpoint: Some("https://auth.example.com/revoke".into()),
                code_challenge_methods_supported: vec!["S256".into()],
                authorization_response_iss_parameter_supported: false,
            },
            issuer: "https://auth.example.com".into(),
            resource: "https://mcp.example.com/mcp".into(),
            scope: scope.map(str::to_owned),
        }
    }

    fn client() -> StoredClient {
        StoredClient {
            client_id: "cid".into(),
            client_secret: None,
            redirect_uri: "http://127.0.0.1:5/callback".into(),
            issuer: "https://auth.example.com".into(),
            registered_at_ms: 1,
        }
    }

    #[test]
    fn issued_token_carries_endpoints_and_falls_back_to_requested_scope() {
        let response = TokenResponse {
            access_token: "secret-access".into(),
            refresh_token: Some("secret-refresh".into()),
            expires_in_sec: Some(3600),
            scope: None,
        };
        let token = issued_token(response, &discovered(Some("read")), &client(), 10_000);
        assert_eq!(token.expires_at_ms, Some(10_000 + 3_600_000));
        assert_eq!(token.scope.as_deref(), Some("read"));
        assert_eq!(token.resource, "https://mcp.example.com/mcp");
        assert_eq!(token.client_id, "cid");
        assert_eq!(
            token.revocation_endpoint.as_deref(),
            Some("https://auth.example.com/revoke")
        );
        assert!(token.refresh_lost_at_ms.is_none());
        let debug = format!("{token:?}");
        assert!(
            !debug.contains("secret-"),
            "debug output must be redacted: {debug}"
        );
    }

    #[test]
    fn issued_token_keeps_granted_scope_and_no_expiry() {
        let response = TokenResponse {
            access_token: "at".into(),
            refresh_token: None,
            expires_in_sec: None,
            scope: Some("granted".into()),
        };
        let token = issued_token(response, &discovered(Some("read")), &client(), 5);
        assert_eq!(token.scope.as_deref(), Some("granted"));
        assert!(token.expires_at_ms.is_none());
        assert!(!token.needs_refresh(i64::MAX));
    }
}
