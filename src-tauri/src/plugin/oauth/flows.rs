//! 授权流程的发起、取消与手工回调（方案 C O1，对齐稿 v2 §9.5）。
//!
//! - [`PluginOAuthBroker::begin_flow`]：建 pending、起回环监听，带回 `flow_id` 与等了结的一端；
//!   图形版和桥层都经 `service` 走这一个入口；
//! - [`PluginOAuthBroker::cancel_flow`]：按 `flow_id` 摘掉 pending（回环监听随之关闭）；
//! - [`PluginOAuthBroker::complete_manual`]：纯终端下浏览器最后跳到 `127.0.0.1:端口` 连不上，用户把地址栏
//!   里的完整地址粘回来。先当场核对是不是这次授权的回调（state、host、port、path），对了再交给
//!   [`PluginOAuthBroker::handle_callback_url`]，与真实回调走同一条校验和换令牌路径。
//!
//! state、code 只在内存里，不进日志；对外只认 `flow_id`。

use super::*;
use crate::host::oauth_flow::{flow_channel, flow_id_for_state, FlowDone, ManualError};

/// 发起结果：图形版要的 [`PluginOAuthBeginResult`]，加上桥层要的 flow 信息。
pub struct PluginFlowBegun {
    pub result: PluginOAuthBeginResult,
    pub flow_id: String,
    pub redirect_uri: String,
    pub done: FlowDone,
}

impl PluginOAuthBroker {
    /// 发起一次授权：同一插件同一凭据已有进行中的会被顶掉（它的回环监听随之关闭）。
    pub async fn begin_flow(
        self: &Arc<Self>,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        plugin_version: &str,
        declaration: &PluginCredentialManifest,
    ) -> Result<PluginFlowBegun, PluginOAuthError> {
        use crate::plugin::manifest::PluginOAuthCallbackMode;

        self.ensure_current_scope(scope)?;
        let oauth = declaration.oauth2.as_ref().ok_or_else(|| {
            oauth_error(
                "PLUGIN_OAUTH_MANIFEST_INVALID",
                "OAuth credential declaration is missing oauth2",
                false,
            )
        })?;
        self.required_client_secret(scope, plugin_id, &declaration.id, oauth.client_auth)?;

        let (redirect_uri, listener) = match oauth.callback_mode {
            PluginOAuthCallbackMode::CustomScheme => (CUSTOM_CALLBACK_URI.to_owned(), None),
            PluginOAuthCallbackMode::Loopback => {
                let listener = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|error| {
                    oauth_error("PLUGIN_OAUTH_CALLBACK_UNAVAILABLE", error.to_string(), true)
                })?;
                let address = listener.local_addr().map_err(|error| {
                    oauth_error("PLUGIN_OAUTH_CALLBACK_UNAVAILABLE", error.to_string(), true)
                })?;
                (
                    format!(
                        "http://127.0.0.1:{}{LOOPBACK_CALLBACK_PATH}",
                        address.port()
                    ),
                    Some(listener),
                )
            }
            PluginOAuthCallbackMode::HttpsRelay => {
                return self
                    .begin_relay_flow(scope, plugin_id, plugin_version, declaration, oauth)
                    .await;
            }
        };
        let state = random_urlsafe(32);
        let flow_id = flow_id_for_state(&state);
        let verifier = random_urlsafe(64);
        let challenge = pkce_challenge(&verifier);
        let authorization_url = authorization_url(oauth, &redirect_uri, &state, &challenge)?;
        let (notifier, done) = flow_channel();
        let (guard, stop) = tokio::sync::oneshot::channel();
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
                code_verifier: verifier,
                redirect_uri: redirect_uri.clone(),
                expires_at: Instant::now() + AUTHORIZATION_TIMEOUT,
                flow_id: flow_id.clone(),
                done: Some(notifier),
                _listener_guard: listener.is_some().then_some(guard),
                relay: false,
            },
        );
        drop(pending);
        if let Some(listener) = listener {
            let broker = self.clone();
            crate::runtime::spawn_background(async move {
                broker.serve_loopback_once(listener, state, stop).await;
            });
        }
        Ok(PluginFlowBegun {
            result: PluginOAuthBeginResult {
                authorization_url,
                callback_mode: match oauth.callback_mode {
                    PluginOAuthCallbackMode::CustomScheme => "custom_scheme",
                    PluginOAuthCallbackMode::Loopback => "loopback",
                    PluginOAuthCallbackMode::HttpsRelay => super::relay::CALLBACK_MODE,
                }
                .to_owned(),
                expires_at: crate::credentials::jwt::now_secs()
                    + AUTHORIZATION_TIMEOUT.as_secs() as i64,
            },
            flow_id,
            redirect_uri,
            done,
        })
    }

    /// 摘掉一次授权并报失败（回环监听超时、出错）。
    pub(super) async fn fail_pending(&self, state: &str, code: &'static str) {
        let flow = self.pending.lock().await.remove(state);
        if let Some(done) = flow.and_then(|flow| flow.done) {
            done.notify(Err(FlowFailure::new(code)));
        }
    }

    /// 按 `flow_id` 取消；返回有没有这次授权。等了结的一端收到关闭。
    pub async fn cancel_flow(&self, flow_id: &str) -> bool {
        let mut pending = self.pending.lock().await;
        let before = pending.len();
        pending.retain(|_, flow| flow.flow_id != flow_id);
        before != pending.len()
    }

    /// 这个插件的这个凭据有没有还没过期的授权在等。
    pub async fn has_pending(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
    ) -> bool {
        self.pending.lock().await.values().any(|flow| {
            flow.expires_at > Instant::now()
                && flow.scope.tenant_id == scope.tenant_id
                && flow.scope.user_hash == scope.user_hash
                && flow.plugin_id == plugin_id
                && flow.credential_id == credential_id
        })
    }

    /// 粘回来的回调地址：先核对它属于这次授权（state、host、port、path、参数不重复），
    /// 对了就在后台交给 [`Self::handle_callback_url`]，结果经 `done` 报出。
    pub async fn complete_manual(
        self: &Arc<Self>,
        flow_id: &str,
        callback_url: &str,
    ) -> Result<(), ManualError> {
        let (state, redirect_uri) = {
            let pending = self.pending.lock().await;
            let (state, flow) = pending
                .iter()
                .find(|(_, flow)| flow.flow_id == flow_id)
                .ok_or(ManualError::NotFound)?;
            if flow.relay {
                return Err(ManualError::Unsupported);
            }
            (state.clone(), flow.redirect_uri.clone())
        };
        if !manual_callback_matches(callback_url, &state, &redirect_uri) {
            return Err(ManualError::Invalid);
        }
        let broker = self.clone();
        let callback = callback_url.trim().to_owned();
        crate::runtime::spawn_background(async move {
            if let Err(error) = broker.handle_callback_url(&callback).await {
                tracing::warn!(code = error.code, "plugin OAuth pasted callback rejected");
            }
        });
        Ok(())
    }
}

/// 纯函数：粘回来的地址是不是这次授权的回调。state 只许出现一次且等于这次的，
/// 地址的 scheme / host / port / path 与 `redirect_uri` 一致（复用 [`validate_callback_target`]）。
pub(super) fn manual_callback_matches(callback_url: &str, state: &str, redirect_uri: &str) -> bool {
    let Ok(url) = url::Url::parse(callback_url.trim()) else {
        return false;
    };
    let mut states = url.query_pairs().filter(|(name, _)| name == "state");
    let state_ok =
        states.next().is_some_and(|(_, value)| value == state) && states.next().is_none();
    let codes = url.query_pairs().filter(|(name, _)| name == "code").count();
    state_ok && codes <= 1 && validate_callback_target(&url, redirect_uri).is_ok()
}
