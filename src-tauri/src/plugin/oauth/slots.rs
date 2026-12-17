use super::*;

impl PluginOAuthBroker {
    pub async fn exchange_authorization_code(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        declaration: &PluginCredentialManifest,
        code: String,
        code_verifier: String,
        redirect_uri: String,
    ) -> Result<PluginOAuthLease, PluginOAuthError> {
        let scope_generation = self
            .scope_generation
            .load(std::sync::atomic::Ordering::Acquire);
        self.ensure_current_scope(scope)?;
        let oauth = declaration.oauth2.as_ref().ok_or_else(|| {
            oauth_error(
                "PLUGIN_OAUTH_MANIFEST_INVALID",
                "OAuth credential declaration is missing oauth2",
                false,
            )
        })?;
        let key = slot_key(scope, plugin_id, &declaration.id);
        let lock = self.slot_lock(&key).await;
        let _guard = lock.lock().await;
        let previous = self.load_session(scope, plugin_id, &declaration.id)?;
        let client_secret =
            self.required_client_secret(scope, plugin_id, &declaration.id, oauth.client_auth)?;
        let response = self
            .transport
            .exchange(OAuthTokenRequest {
                oauth: oauth.clone(),
                grant: OAuthGrant::AuthorizationCode {
                    code,
                    code_verifier,
                    redirect_uri,
                },
                client_secret,
            })
            .await
            .map_err(|error| self.transport_error(&key, error))?;
        if scope_generation
            != self
                .scope_generation
                .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err(oauth_error(
                "PLUGIN_OAUTH_CONTEXT_CHANGED",
                "OAuth account scope changed during authorization",
                true,
            ));
        }
        let next = parse_token_response(
            oauth,
            response,
            previous.as_ref(),
            credential_binding_hash(declaration),
        )?;
        self.persist_session(scope, plugin_id, &declaration.id, &next)?;
        self.clear_backoff(&key);
        Ok(lease_from_session(next, true))
    }

    pub(super) fn required_client_secret(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
        auth: PluginOAuthClientAuth,
    ) -> Result<Option<String>, PluginOAuthError> {
        if auth == PluginOAuthClientAuth::None {
            return Ok(None);
        }
        self.load_secret(scope, plugin_id, &client_secret_slot(credential_id))?
            .map(Some)
            .ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_CLIENT_SECRET_REQUIRED",
                    "OAuth client secret is not configured",
                    false,
                )
            })
    }

    pub(super) fn load_secret(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        slot: &str,
    ) -> Result<Option<String>, PluginOAuthError> {
        self.store
            .load(scope, plugin_id, slot)
            .map_err(keyring_error)
    }

    pub(super) fn load_session(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
    ) -> Result<Option<PluginOAuthSession>, PluginOAuthError> {
        let Some(raw) = self.load_secret(scope, plugin_id, &session_slot(credential_id))? else {
            return Ok(None);
        };
        let session: PluginOAuthSession = serde_json::from_str(&raw).map_err(|_| {
            oauth_error(
                "PLUGIN_OAUTH_SESSION_INVALID",
                "Stored OAuth session is invalid",
                false,
            )
        })?;
        if session.version != OAUTH_SESSION_VERSION {
            return Err(oauth_error(
                "PLUGIN_OAUTH_SESSION_INVALID",
                "Stored OAuth session version is unsupported",
                false,
            ));
        }
        Ok(Some(session))
    }

    pub(super) fn persist_session(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
        session: &PluginOAuthSession,
    ) -> Result<(), PluginOAuthError> {
        let raw = serde_json::to_string(session).map_err(|_| {
            oauth_error(
                "PLUGIN_OAUTH_SESSION_INVALID",
                "OAuth session could not be serialized",
                false,
            )
        })?;
        self.store
            .store(scope, plugin_id, &session_slot(credential_id), &raw)
            .map_err(keyring_error)
    }

    pub(super) fn ensure_current_scope(
        &self,
        expected: &AccountScopeSnapshot,
    ) -> Result<(), PluginOAuthError> {
        let current = self.account_scope.snapshot();
        if current.tenant_id != expected.tenant_id || current.user_hash != expected.user_hash {
            return Err(oauth_error(
                "PLUGIN_OAUTH_CONTEXT_CHANGED",
                "Account scope changed during OAuth operation",
                false,
            ));
        }
        Ok(())
    }

    pub(super) async fn slot_lock(&self, key: &OAuthSlotKey) -> Arc<Mutex<()>> {
        let mut locks = self.slot_locks.lock().await;
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub(super) fn ensure_not_backed_off(&self, key: &OAuthSlotKey) -> Result<(), PluginOAuthError> {
        if self
            .backoffs
            .lock()
            .expect("OAuth backoff mutex poisoned")
            .get(key)
            .is_some_and(|state| state.retry_at > Instant::now())
        {
            return Err(oauth_error(
                "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE",
                "OAuth refresh is temporarily backed off",
                true,
            ));
        }
        Ok(())
    }

    pub(super) fn transport_error(
        &self,
        key: &OAuthSlotKey,
        error: OAuthTransportError,
    ) -> PluginOAuthError {
        let code = match error.kind {
            OAuthTransportErrorKind::Transient => "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE",
            OAuthTransportErrorKind::InvalidResponse => "PLUGIN_OAUTH_RESPONSE_INVALID",
            OAuthTransportErrorKind::Rejected(code) => code,
        };
        let retryable = error.kind == OAuthTransportErrorKind::Transient;
        if retryable {
            self.record_backoff(key, None);
        }
        oauth_error(code, error.message, retryable)
    }

    pub(super) fn record_backoff(&self, key: &OAuthSlotKey, retry_after: Option<u64>) {
        let retry_after = retry_after.unwrap_or(60).clamp(1, 3600);
        let mut values = self.backoffs.lock().expect("OAuth backoff mutex poisoned");
        let failures = values
            .get(key)
            .map_or(1, |state| state.failures.saturating_add(1));
        let seconds = retry_after
            .max(60_u64.saturating_mul(1_u64 << failures.min(6).saturating_sub(1)))
            .min(3600);
        values.insert(
            key.clone(),
            BackoffState {
                failures,
                retry_at: Instant::now() + Duration::from_secs(seconds),
            },
        );
    }

    pub(super) fn clear_backoff(&self, key: &OAuthSlotKey) {
        self.backoffs
            .lock()
            .expect("OAuth backoff mutex poisoned")
            .remove(key);
    }
}
