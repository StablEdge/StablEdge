//! 中转授权的发起与后台轮询。

use super::http::{RelayCall, RelayTransport};
use super::page::{check_config, relay_authorization_url};
use super::wire::{self, RelayBegin, RelayConfig, RelayError, RelayExchange};
use super::*;
use crate::host::oauth_flow::{flow_channel, flow_id_for_state};

/// 失败连发时轮询间隔最多拉长到这么久。
const MAX_BACKOFF: Duration = Duration::from_secs(10);
/// 6404 的 `Retry-After` 夹在这个范围里。
const RETRY_AFTER_MAX_SECS: u64 = 60;

/// 一次轮询要带的东西（state、verifier 只在内存里）。
struct PollJob {
    scope: AccountScopeSnapshot,
    plugin_id: String,
    plugin_version: String,
    credential_id: String,
    state: String,
    code_verifier: Option<String>,
    deadline: Instant,
    scope_generation: u64,
}

impl PluginOAuthBroker {
    /// `https_relay`：取 UB 配置、登记 `sha256(state)`、拼授权页，后台轮询到了结。
    pub(in crate::plugin::oauth) async fn begin_relay_flow(
        self: &Arc<Self>,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        plugin_version: &str,
        declaration: &PluginCredentialManifest,
        oauth: &PluginOAuthManifest,
    ) -> Result<PluginFlowBegun, PluginOAuthError> {
        let scope_generation = self
            .scope_generation
            .load(std::sync::atomic::Ordering::Acquire);
        let env = self.relay_env();
        let transport = env.connect().await?;
        let query = vec![
            ("plugin_id", plugin_id.to_owned()),
            ("credential_id", declaration.id.clone()),
        ];
        let config: RelayConfig = wire::call(&*transport, RelayCall::get(wire::PATH_CONFIG, query))
            .await
            .map_err(RelayError::into_oauth)?;
        check_config(oauth, &config)?;
        let state = random_urlsafe(32);
        let verifier = random_urlsafe(64);
        let body = serde_json::json!({
            "plugin_id": plugin_id,
            "credential_id": declaration.id,
            "state_hash": wire::state_hash(&state),
        });
        let begun: RelayBegin = wire::call(&*transport, RelayCall::post(wire::PATH_BEGIN, body))
            .await
            .map_err(RelayError::into_oauth)?;
        let lifetime = Duration::from_secs(begun.expires_in.min(MAX_FLOW_SECS));
        let authorization_url = relay_authorization_url(oauth, &config, &state, &verifier)?;
        self.ensure_current_scope(scope)?;

        let flow_id = flow_id_for_state(&state);
        let (notifier, done) = flow_channel();
        let (guard, stop) = tokio::sync::oneshot::channel();
        let deadline = Instant::now() + lifetime;
        let mut pending = self.pending.lock().await;
        pending.retain(|_, flow| {
            flow.expires_at > Instant::now()
                && !(flow.scope.tenant_id == scope.tenant_id
                    && flow.scope.user_hash == scope.user_hash
                    && flow.plugin_id == plugin_id
                    && flow.credential_id == declaration.id)
        });
        pending.insert(
            state.clone(),
            PendingOAuthFlow {
                scope: scope.clone(),
                plugin_id: plugin_id.to_owned(),
                plugin_version: plugin_version.to_owned(),
                credential_id: declaration.id.clone(),
                code_verifier: String::new(),
                redirect_uri: config.redirect_uri.clone(),
                expires_at: deadline,
                flow_id: flow_id.clone(),
                done: Some(notifier),
                _listener_guard: Some(guard),
                relay: true,
            },
        );
        drop(pending);
        let job = PollJob {
            scope: scope.clone(),
            plugin_id: plugin_id.to_owned(),
            plugin_version: plugin_version.to_owned(),
            credential_id: declaration.id.clone(),
            state,
            code_verifier: config.pkce.then_some(verifier),
            deadline,
            scope_generation,
        };
        let broker = self.clone();
        crate::runtime::spawn_background(async move {
            broker.poll_relay(env, transport, job, stop).await;
        });
        Ok(PluginFlowBegun {
            result: PluginOAuthBeginResult {
                authorization_url,
                callback_mode: CALLBACK_MODE.to_owned(),
                expires_at: crate::credentials::jwt::now_secs() + lifetime.as_secs() as i64,
            },
            flow_id,
            redirect_uri: config.redirect_uri,
            done,
        })
    }

    /// 每 2 秒问一次 UB，直到了结、过期、被取消（`stop` 的发送端随 pending 被丢掉）。
    async fn poll_relay(
        &self,
        env: Arc<dyn RelayEnv>,
        transport: Arc<dyn RelayTransport>,
        job: PollJob,
        mut stop: tokio::sync::oneshot::Receiver<()>,
    ) {
        let mut wait = POLL_INTERVAL;
        let mut failures: u32 = 0;
        loop {
            if Instant::now() >= job.deadline {
                return self
                    .fail_pending(&job.state, "PLUGIN_OAUTH_STATE_EXPIRED")
                    .await;
            }
            tokio::select! {
                _ = env.sleep(wait) => {}
                _ = &mut stop => return,
            }
            if Instant::now() >= job.deadline {
                return self
                    .fail_pending(&job.state, "PLUGIN_OAUTH_STATE_EXPIRED")
                    .await;
            }
            let mut body = serde_json::json!({
                "plugin_id": job.plugin_id,
                "credential_id": job.credential_id,
                "state": job.state,
            });
            if let Some(verifier) = job.code_verifier.as_ref() {
                body["code_verifier"] = Value::from(verifier.as_str());
            }
            let call = RelayCall::post(wire::PATH_EXCHANGE, body);
            wait = POLL_INTERVAL;
            let outcome = match wire::call::<RelayExchange>(&*transport, call).await {
                Ok(exchange) => match exchange.status.clone().as_str() {
                    "pending" => {
                        failures = 0;
                        continue;
                    }
                    "done" => return self.finish_relay(&*env, &job, exchange).await,
                    "expired" => "PLUGIN_OAUTH_STATE_EXPIRED",
                    "error" => wire::exchange_error(exchange.error_code.as_deref()),
                    _ => CODE_FAILED,
                },
                Err(RelayError::RateLimited(after)) => {
                    let seconds = after.unwrap_or(POLL_INTERVAL.as_secs());
                    wait = Duration::from_secs(
                        seconds.clamp(POLL_INTERVAL.as_secs(), RETRY_AFTER_MAX_SECS),
                    );
                    continue;
                }
                Err(RelayError::Unavailable(_) | RelayError::UpstreamFailed) => {
                    failures = failures.saturating_add(1);
                    wait = (POLL_INTERVAL * failures.min(5)).min(MAX_BACKOFF);
                    continue;
                }
                Err(error) => error.into_oauth().code,
            };
            return self.fail_pending(&job.state, outcome).await;
        }
    }

    /// `done`：摘掉 pending（已被取消就作罢），复核后把令牌写进本机钥匙串，结果报给发起方。
    async fn finish_relay(&self, env: &dyn RelayEnv, job: &PollJob, exchange: RelayExchange) {
        let Some(mut pending) = self.pending.lock().await.remove(&job.state) else {
            return;
        };
        let done = pending.done.take();
        drop(pending);
        let result = self.store_relay_token(env, job, exchange).await;
        if let Err(error) = &result {
            tracing::warn!(code = error.code, "plugin OAuth relay authorization failed");
        }
        if let Some(done) = done {
            done.notify(result.map_err(|error| FlowFailure::new(error.code)));
        }
    }

    async fn store_relay_token(
        &self,
        env: &dyn RelayEnv,
        job: &PollJob,
        exchange: RelayExchange,
    ) -> Result<(), PluginOAuthError> {
        let changed = |message: &str| oauth_error("PLUGIN_OAUTH_CONTEXT_CHANGED", message, false);
        self.ensure_current_scope(&job.scope)?;
        if job.scope_generation
            != self
                .scope_generation
                .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err(changed("OAuth account scope changed during authorization"));
        }
        let declaration = env
            .recheck(
                &job.scope,
                &job.plugin_id,
                &job.plugin_version,
                &job.credential_id,
            )
            .map_err(|error| oauth_error("PLUGIN_OAUTH_CONTEXT_CHANGED", error, false))?;
        let oauth = declaration
            .oauth2
            .as_ref()
            .filter(|oauth| is_https_relay(oauth))
            .ok_or_else(|| changed("OAuth declaration changed during authorization"))?;
        let token = exchange.token.as_ref().ok_or_else(|| {
            oauth_error(
                "PLUGIN_OAUTH_RESPONSE_INVALID",
                "OAuth relay response is missing the token",
                false,
            )
        })?;
        let body = wire::token_body(token, exchange.raw_metadata.as_ref(), &exchange.client_id);
        let key = slot_key(&job.scope, &job.plugin_id, &declaration.id);
        let lock = self.slot_lock(&key).await;
        let _guard = lock.lock().await;
        let previous = self.load_session(&job.scope, &job.plugin_id, &declaration.id)?;
        let response = OAuthTokenHttpResponse {
            status: 200,
            body,
            retry_after_seconds: None,
        };
        let next = parse_token_response(
            &parse_view(oauth),
            response,
            previous.as_ref(),
            credential_binding_hash(&declaration),
        )?;
        self.persist_session(&job.scope, &job.plugin_id, &declaration.id, &next)?;
        self.clear_backoff(&key);
        Ok(())
    }
}
