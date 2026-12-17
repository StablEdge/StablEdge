//! OAuth 令牌的刷新与带令牌连接：连接前取令牌（快过期先刷新）、401 后单飞刷新一次再连、
//! 空闲连接到期前主动刷新、刷新被拒标 `needs_auth`。令牌不进日志、错误文本或网关响应。
//!
//! 钥匙串读写走 [`OAuthVault`]（发起时捕获的账号快照），见 `service_oauth_token`。

use super::client::connection::shutdown_shared;
use super::client::handler::McpClientHandler;
use super::client::remote_plan::{oauth_plan, RemotePlan};
use super::client::{Connection, EventLog};
use super::codes::{McpResult, LOCAL_MCP_AUTH_REQUIRED};
use super::config::store;
use super::constants_oauth::{OAUTH_REFRESH_REPLAY_WINDOW_MS, OAUTH_REFRESH_SKEW_MS};
use super::oauth::failed;
use super::oauth::flow::{self, RefreshOutcome};
use super::oauth::http::OAuthHttp;
use super::oauth::tokens::StoredToken;
use super::service::McpService;
use super::service_lifecycle::is_idle;
use super::service_oauth_token::{auth_required, is_oauth, OAuthVault};
use super::types::McpServerRecord;
use crate::security::secret_env::mask::Masker;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

impl McpService {
    /// 连接前取令牌：没有令牌标 `needs_auth`；过期前 5 分钟内先刷新（单飞），刷新暂时失败而令牌还没过期就先用着。
    pub(super) async fn oauth_bearer(&self, record: &McpServerRecord) -> McpResult<StoredToken> {
        let vault = self.oauth_vault();
        let Some(token) = vault.load_token(&record.id).await? else {
            self.mark_needs_auth(&record.id);
            return Err(auth_required());
        };
        let now = super::now_ms();
        if token.needs_refresh(now) {
            if token.refresh_token.is_none() {
                if token.is_expired(now) {
                    self.mark_needs_auth(&record.id);
                    return Err(auth_required());
                }
                return Ok(token);
            }
            return match self.refresh_locked(&vault, record, &token.digest()).await {
                Ok(fresh) => Ok(fresh),
                Err(error) if error.code != LOCAL_MCP_AUTH_REQUIRED && !token.is_expired(now) => {
                    Ok(token)
                }
                Err(error) => Err(error),
            };
        }
        Ok(token)
    }

    /// 服务器回 401：单飞刷新一次（别的调用已刷新过就直接用新的）。没有 refresh token 直接标 `needs_auth`。
    pub(super) async fn oauth_after_401(
        &self,
        record: &McpServerRecord,
        stale_digest: &str,
    ) -> McpResult<StoredToken> {
        let vault = self.oauth_vault();
        self.refresh_locked(&vault, record, stale_digest).await
    }

    /// 单飞刷新。拿锁后重读钥匙串：令牌已不是 `stale_digest` 那一份说明别人刚刷新过，直接返回。
    /// 刷新响应丢失（没拿到响应）时立即用旧 refresh token 重试一次，但只在首次丢失后 30 分钟内；
    /// 授权服务器拒绝（`invalid_grant` 等）标 `needs_auth`，不再重试。
    async fn refresh_locked(
        &self,
        vault: &OAuthVault,
        record: &McpServerRecord,
        stale_digest: &str,
    ) -> McpResult<StoredToken> {
        let id = record.id.as_str();
        let _guard = self.oauth.refresh.lock(id).await;
        let Some(current) = vault.load_token(id).await? else {
            self.mark_needs_auth(id);
            return Err(auth_required());
        };
        if current.digest() != stale_digest {
            return Ok(current);
        }
        if current.refresh_token.is_none() {
            self.mark_needs_auth(id);
            return Err(auth_required());
        }
        let http = OAuthHttp::new(&oauth_plan(&record.draft, false)?)?;
        let now = super::now_ms();
        let mut outcome = flow::refresh(&http, &current).await;
        let replay_allowed = current
            .refresh_lost_at_ms
            .is_none_or(|lost| now.saturating_sub(lost) <= OAUTH_REFRESH_REPLAY_WINDOW_MS);
        if outcome == RefreshOutcome::Lost && replay_allowed {
            outcome = flow::refresh(&http, &current).await;
        }
        match outcome {
            RefreshOutcome::Refreshed(response) => {
                let next = current.rotated(response, super::now_ms());
                // 新一组写成功才算换完；写失败时钥匙串里还是旧一组。
                vault.save_token(id, &next).await?;
                tracing::info!(server_id = id, "mcp oauth token refreshed");
                Ok(next)
            }
            RefreshOutcome::Rejected(code) => {
                tracing::warn!(server_id = id, code = %code, "mcp oauth refresh rejected");
                self.mark_needs_auth(id);
                Err(auth_required())
            }
            RefreshOutcome::Transient => Err(failed("refresh", "authorization server unavailable")),
            RefreshOutcome::Lost => {
                if current.refresh_lost_at_ms.is_none() {
                    let mut marked = current.clone();
                    marked.refresh_lost_at_ms = Some(now);
                    if let Err(error) = vault.save_token(id, &marked).await {
                        tracing::warn!(
                            server_id = id,
                            code = error.code,
                            "mcp oauth marker not saved"
                        );
                    }
                }
                Err(failed(
                    "refresh",
                    "no response from the authorization server",
                ))
            }
        }
    }

    fn open_handler(
        &self,
        plan: &RemotePlan,
        events: &EventLog,
        dirty: &Arc<AtomicBool>,
    ) -> McpClientHandler {
        let masker = Arc::new(Masker::new(&plan.secrets));
        McpClientHandler::new(events.clone(), masker, dirty.clone())
    }

    async fn open_with_token(
        &self,
        record: &McpServerRecord,
        plan: &mut RemotePlan,
        token: &StoredToken,
        events: &EventLog,
        dirty: &Arc<AtomicBool>,
        startup: Duration,
    ) -> McpResult<Connection> {
        plan.set_bearer(&token.access_token);
        self.with_runtime(&record.id, |rt| {
            rt.oauth_digest = Some(token.digest());
            // 没有 refresh token 就不主动刷新（到期后服务器回 401 时标 needs_auth）。
            rt.oauth_expires_at_ms = token.refresh_token.as_ref().and(token.expires_at_ms);
        });
        let handler = self.open_handler(plan, events, dirty);
        Connection::open_remote(plan, handler, startup).await
    }

    /// 远程连接（握手）：声明了 OAuth 的服务器注入令牌；握手 401 时刷新一次再连，仍 401 标 `needs_auth`。
    pub(super) async fn open_remote_authed(
        &self,
        record: &McpServerRecord,
        plan: &mut RemotePlan,
        events: &EventLog,
        dirty: &Arc<AtomicBool>,
        startup: Duration,
    ) -> McpResult<Connection> {
        if !is_oauth(record) {
            let handler = self.open_handler(plan, events, dirty);
            return Connection::open_remote(plan, handler, startup).await;
        }
        let token = self.oauth_bearer(record).await?;
        let first = self
            .open_with_token(record, plan, &token, events, dirty, startup)
            .await;
        match first {
            Err(error) if error.code == LOCAL_MCP_AUTH_REQUIRED => {}
            other => return other,
        }
        let token = self.oauth_after_401(record, &token.digest()).await?;
        let second = self
            .open_with_token(record, plan, &token, events, dirty, startup)
            .await;
        if matches!(&second, Err(error) if error.code == LOCAL_MCP_AUTH_REQUIRED) {
            self.mark_needs_auth(&record.id);
        }
        second
    }

    /// 连接当前用的令牌摘要（调用前取，401 时据此判断别人是否已刷新过）。
    pub(super) fn bearer_digest(&self, server_id: &str) -> Option<String> {
        self.with_runtime(server_id, |rt| rt.oauth_digest.clone())
    }

    /// 主动刷新：连接空闲且令牌 5 分钟内到期时先刷新（单飞），拿到新令牌才摘掉连接，
    /// 调用方随后走冷启动按新令牌连。暂时失败就继续用现在的连接，并不再主动刷新（免得每次调用都试），
    /// 到期后服务器回 401 时走 401 路径；刷新被拒（已标 needs_auth）就摘掉连接。
    /// 调用进行中（连接被别人持有）时不动。
    pub(super) async fn refresh_before_expiry(&self, server_id: &str) {
        let now = super::now_ms();
        let due = {
            let runtimes = self.runtimes.lock().expect("mcp runtimes lock poisoned");
            runtimes.get(server_id).and_then(|rt| {
                let idle = rt.conn.as_ref().is_some_and(is_idle);
                let due = rt
                    .oauth_expires_at_ms
                    .is_some_and(|at| at.saturating_sub(now) <= OAUTH_REFRESH_SKEW_MS);
                (idle && due).then(|| rt.oauth_digest.clone()).flatten()
            })
        };
        let Some(digest) = due else { return };
        let id = server_id.to_owned();
        let record = match self.db(move |conn| store::require(conn, &id)).await {
            Ok(record) if is_oauth(&record) => record,
            _ => return,
        };
        let vault = self.oauth_vault();
        let result = self.refresh_locked(&vault, &record, &digest).await;
        let drop_conn = match &result {
            Ok(token) => token.digest() != digest,
            Err(error) => error.code == LOCAL_MCP_AUTH_REQUIRED,
        };
        let taken = self.with_runtime(server_id, |rt| {
            if !drop_conn {
                rt.oauth_expires_at_ms = None;
                return None;
            }
            if !rt.conn.as_ref().is_some_and(is_idle) {
                return None;
            }
            rt.events
                .stopped("reconnecting with a refreshed access token");
            rt.conn.take()
        });
        if let Err(error) = &result {
            tracing::info!(
                server_id,
                code = error.code,
                "mcp oauth proactive refresh failed"
            );
        }
        if let Some(conn) = taken {
            shutdown_shared(conn).await;
        }
    }

    /// 调用中途 401：单飞刷新一次，摘掉这条（还是同一条的）连接，按新令牌重连。
    pub(super) async fn reconnect_after_401(
        &self,
        record: &McpServerRecord,
        failed_conn: &Arc<Connection>,
        stale_digest: Option<&str>,
    ) -> McpResult<Arc<Connection>> {
        self.oauth_after_401(record, stale_digest.unwrap_or_default())
            .await?;
        self.drop_connection_if(&record.id, failed_conn).await;
        self.ensure_connected(&record.id).await
    }
}
