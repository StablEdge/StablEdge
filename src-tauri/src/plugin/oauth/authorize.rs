use super::*;

impl PluginOAuthBroker {
    pub fn new(keyring: Arc<ApiKeyStore>, account_scope: Arc<AccountScope>) -> Self {
        Self::with_dependencies(
            account_scope,
            Arc::new(ReqwestOAuthTransport),
            Arc::new(KeyringPluginOAuthStore { keyring }),
        )
    }

    pub fn with_dependencies(
        account_scope: Arc<AccountScope>,
        transport: Arc<dyn OAuthTransport>,
        store: Arc<dyn PluginOAuthStore>,
    ) -> Self {
        Self {
            store,
            account_scope,
            transport,
            slot_locks: Mutex::new(HashMap::new()),
            backoffs: StdMutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            scope_generation: std::sync::atomic::AtomicU64::new(0),
            relay: Default::default(),
        }
    }

    /// 回调地址（回环监听收到的、deep-link 的、终端里粘回来的）：校验 state、host、port、path
    /// 后换令牌。找到了这次授权就把结果报给发起方（`done`），成败都报。
    pub async fn handle_callback_url(&self, callback_url: &str) -> Result<(), PluginOAuthError> {
        let url = url::Url::parse(callback_url).map_err(|_| {
            oauth_error(
                "PLUGIN_OAUTH_CALLBACK_INVALID",
                "OAuth callback URL is invalid",
                false,
            )
        })?;
        let state_count = url
            .query_pairs()
            .filter(|(name, _)| name == "state")
            .count();
        let code_count = url.query_pairs().filter(|(name, _)| name == "code").count();
        if state_count != 1 || code_count > 1 {
            return Err(oauth_error(
                "PLUGIN_OAUTH_CALLBACK_INVALID",
                "OAuth callback contains duplicate protocol parameters",
                false,
            ));
        }
        let params: HashMap<String, String> = url.query_pairs().into_owned().collect();
        let state = params
            .get("state")
            .filter(|value| !value.is_empty())
            .ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_STATE_INVALID",
                    "OAuth callback is missing state",
                    false,
                )
            })?;
        let mut pending = self.pending.lock().await.remove(state).ok_or_else(|| {
            oauth_error(
                "PLUGIN_OAUTH_STATE_INVALID",
                "OAuth state is unknown or already consumed",
                false,
            )
        })?;
        let done = pending.done.take();
        let result = self.finish_callback(&url, &params, pending).await;
        if let Some(done) = done {
            done.notify(match &result {
                Ok(()) => Ok(()),
                Err(error) => Err(FlowFailure::new(error.code)),
            });
        }
        result
    }

    async fn finish_callback(
        &self,
        url: &url::Url,
        params: &HashMap<String, String>,
        pending: PendingOAuthFlow,
    ) -> Result<(), PluginOAuthError> {
        if pending.expires_at <= Instant::now() {
            return Err(oauth_error(
                "PLUGIN_OAUTH_STATE_EXPIRED",
                "OAuth authorization expired",
                false,
            ));
        }
        self.ensure_current_scope(&pending.scope)?;
        validate_callback_target(url, &pending.redirect_uri)?;
        if let Some(provider_error) = params.get("error") {
            return Err(oauth_error(
                "PLUGIN_OAUTH_AUTHORIZATION_REJECTED",
                params
                    .get("error_description")
                    .cloned()
                    .unwrap_or_else(|| provider_error.clone()),
                false,
            ));
        }
        let code = params
            .get("code")
            .filter(|value| !value.is_empty())
            .cloned()
            .ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_CALLBACK_INVALID",
                    "OAuth callback is missing authorization code",
                    false,
                )
            })?;
        let declaration = crate::plugin::credentials::declaration_for_enabled_version(
            &pending.scope.user_root,
            &pending.plugin_id,
            &pending.plugin_version,
            &pending.credential_id,
        )
        .map_err(|error| oauth_error("PLUGIN_OAUTH_CONTEXT_CHANGED", error, false))?;
        self.exchange_authorization_code(
            &pending.scope,
            &pending.plugin_id,
            &declaration,
            code,
            pending.code_verifier,
            pending.redirect_uri,
        )
        .await?;
        Ok(())
    }

    pub async fn teardown_account_scope(&self) {
        self.scope_generation
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        self.pending.lock().await.clear();
        self.slot_locks.lock().await.clear();
        self.backoffs
            .lock()
            .expect("oauth backoff lock poisoned")
            .clear();
    }

    pub async fn cancel_plugin(&self, plugin_id: &str) {
        self.pending
            .lock()
            .await
            .retain(|_, flow| flow.plugin_id != plugin_id);
    }

    /// 等一次回环回调。`stop` 的发送端在 pending 里：flow 被取消、顶掉、清空或已经由粘贴完成时
    /// 它被丢掉，这里随即关掉监听。超时报 `PLUGIN_OAUTH_STATE_EXPIRED`。
    pub(super) async fn serve_loopback_once(
        &self,
        listener: TcpListener,
        state: String,
        stop: tokio::sync::oneshot::Receiver<()>,
    ) {
        let accepted = tokio::select! {
            accepted = tokio::time::timeout(AUTHORIZATION_TIMEOUT, listener.accept()) => accepted,
            _ = stop => return,
        };
        let (mut stream, address) = match accepted {
            Ok(Ok(accepted)) => accepted,
            Ok(Err(_)) => {
                return self
                    .fail_pending(&state, "PLUGIN_OAUTH_CALLBACK_UNAVAILABLE")
                    .await
            }
            Err(_) => {
                return self
                    .fail_pending(&state, "PLUGIN_OAUTH_STATE_EXPIRED")
                    .await
            }
        };
        if !address.ip().is_loopback() {
            return self
                .fail_pending(&state, "PLUGIN_OAUTH_CALLBACK_INVALID")
                .await;
        }
        let mut bytes = Vec::with_capacity(2048);
        let mut chunk = [0_u8; 1024];
        while bytes.len() < 8192 {
            let Ok(Ok(read)) =
                tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk)).await
            else {
                return self
                    .fail_pending(&state, "PLUGIN_OAUTH_CALLBACK_INVALID")
                    .await;
            };
            if read == 0 {
                break;
            }
            bytes.extend_from_slice(&chunk[..read]);
            if bytes.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        let target = std::str::from_utf8(&bytes)
            .ok()
            .and_then(|request| request.lines().next())
            .and_then(|line| {
                let mut parts = line.split_whitespace();
                (parts.next() == Some("GET"))
                    .then(|| parts.next())
                    .flatten()
            });
        let result = if let Some(target) = target {
            let port = listener
                .local_addr()
                .ok()
                .map(|value| value.port())
                .unwrap_or(0);
            self.handle_callback_url(&format!("http://127.0.0.1:{port}{target}"))
                .await
        } else {
            self.fail_pending(&state, "PLUGIN_OAUTH_CALLBACK_INVALID")
                .await;
            Err(oauth_error(
                "PLUGIN_OAUTH_CALLBACK_INVALID",
                "OAuth loopback request is invalid",
                false,
            ))
        };
        let (status, title, message) = match result {
            Ok(()) => (
                "200 OK",
                "Authorization complete",
                "You can close this window and return to StablEdge.",
            ),
            Err(_) => (
                "400 Bad Request",
                "Authorization failed",
                "Return to StablEdge and try again.",
            ),
        };
        let body = format!(
            "<!doctype html><meta charset=\"utf-8\"><title>{title}</title><h1>{title}</h1><p>{message}</p>"
        );
        let response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
    }
}
