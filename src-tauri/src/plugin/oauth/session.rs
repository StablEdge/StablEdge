use super::*;

impl PluginOAuthBroker {
    pub fn status(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        declaration: &PluginCredentialManifest,
    ) -> Result<PluginOAuthStatus, PluginOAuthError> {
        let session = self.load_session(scope, plugin_id, &declaration.id)?;
        let binding_matches = session
            .as_ref()
            .is_some_and(|session| session.binding_hash == credential_binding_hash(declaration));
        let client_secret_configured = self
            .load_secret(scope, plugin_id, &client_secret_slot(&declaration.id))?
            .is_some();
        Ok(PluginOAuthStatus {
            authorized: session.as_ref().is_some_and(|session| {
                binding_matches && !session.access_token.is_empty() && !session.reauth_required
            }),
            client_secret_configured,
            expires_at: session.as_ref().and_then(|session| session.expires_at),
            needs_reauthorization: session
                .as_ref()
                .is_some_and(|session| session.reauth_required || !binding_matches),
            last_error_code: session
                .as_ref()
                .and_then(|session| session.last_error_code.clone()),
            metadata: session
                .as_ref()
                .filter(|_| binding_matches)
                .map(|session| session.metadata.clone())
                .unwrap_or_default(),
        })
    }

    pub fn store_client_secret(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
        secret: &str,
    ) -> Result<(), PluginOAuthError> {
        self.store
            .store(scope, plugin_id, &client_secret_slot(credential_id), secret)
            .map_err(keyring_error)
    }

    /// 删 client secret、卸载清凭据、安装时去掉已删的凭据声明都调（图形版和终端桥共用）。
    pub fn delete_client_secret(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
    ) -> Result<(), PluginOAuthError> {
        self.store
            .delete(scope, plugin_id, &client_secret_slot(credential_id))
            .map_err(keyring_error)
    }

    pub fn disconnect(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        credential_id: &str,
    ) -> Result<(), PluginOAuthError> {
        self.store
            .delete(scope, plugin_id, &session_slot(credential_id))
            .map_err(keyring_error)
    }

    pub async fn disconnect_with_revoke(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        declaration: &PluginCredentialManifest,
    ) -> Result<(), PluginOAuthError> {
        let session = self.load_session(scope, plugin_id, &declaration.id)?;
        let oauth = declaration.oauth2.as_ref();
        let client_secret = oauth.and_then(|oauth| {
            (oauth.client_auth != PluginOAuthClientAuth::None)
                .then(|| {
                    self.load_secret(scope, plugin_id, &client_secret_slot(&declaration.id))
                        .ok()
                        .flatten()
                })
                .flatten()
        });
        // 本地删除是权威操作，必须先完成；远端 revoke 失败不能恢复本地授权。
        self.disconnect(scope, plugin_id, &declaration.id)?;
        let (Some(session), Some(oauth), Some(endpoint)) = (
            session,
            oauth,
            oauth.and_then(|oauth| oauth.revoke_endpoint.as_ref()),
        ) else {
            return Ok(());
        };
        let token = session
            .refresh_token
            .as_deref()
            .unwrap_or(&session.access_token);
        let mut fields = BTreeMap::from([
            ("token".to_owned(), token.to_owned()),
            (
                "token_type_hint".to_owned(),
                if session.refresh_token.is_some() {
                    "refresh_token"
                } else {
                    "access_token"
                }
                .to_owned(),
            ),
        ]);
        if oauth.client_auth != PluginOAuthClientAuth::ClientSecretBasic {
            fields.insert("client_id".to_owned(), oauth.client_id.clone());
        }
        if oauth.client_auth == PluginOAuthClientAuth::ClientSecretPost {
            if let Some(secret) = client_secret.as_ref() {
                fields.insert("client_secret".to_owned(), secret.clone());
            }
        }
        let Ok(client) = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
        else {
            return Ok(());
        };
        let mut request = client.post(endpoint).form(&fields);
        if oauth.client_auth == PluginOAuthClientAuth::ClientSecretBasic {
            request = request.basic_auth(&oauth.client_id, client_secret.as_deref());
        }
        let _ = request.send().await;
        Ok(())
    }

    pub async fn ensure_access_token(
        &self,
        scope: &AccountScopeSnapshot,
        plugin_id: &str,
        declaration: &PluginCredentialManifest,
        minimum_ttl_secs: Option<i64>,
        force_refresh: bool,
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
        let minimum_ttl = minimum_ttl_secs
            .unwrap_or(DEFAULT_MINIMUM_TTL_SECS)
            .clamp(0, 600);
        let current = self
            .load_session(scope, plugin_id, &declaration.id)?
            .ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_NOT_AUTHORIZED",
                    "OAuth account has not been authorized",
                    false,
                )
            })?;
        let expected_binding = credential_binding_hash(declaration);
        if current.binding_hash != expected_binding {
            return Err(oauth_error(
                "PLUGIN_OAUTH_REAUTH_REQUIRED",
                "OAuth security binding changed",
                false,
            ));
        }
        let observed_generation = current.generation;
        if !force_refresh && session_usable(&current, minimum_ttl) {
            return Ok(lease_from_session(current, false));
        }

        let key = slot_key(scope, plugin_id, &declaration.id);
        self.ensure_not_backed_off(&key)?;
        let lock = self.slot_lock(&key).await;
        let _guard = lock.lock().await;
        self.ensure_current_scope(scope)?;

        let current = self
            .load_session(scope, plugin_id, &declaration.id)?
            .ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_NOT_AUTHORIZED",
                    "OAuth account has not been authorized",
                    false,
                )
            })?;
        if current.binding_hash != expected_binding {
            return Err(oauth_error(
                "PLUGIN_OAUTH_REAUTH_REQUIRED",
                "OAuth security binding changed",
                false,
            ));
        }
        if force_refresh && current.generation != observed_generation && session_usable(&current, 0)
        {
            return Ok(lease_from_session(current, true));
        }
        if !force_refresh && session_usable(&current, minimum_ttl) {
            return Ok(lease_from_session(current, false));
        }
        if current.reauth_required {
            return Err(oauth_error(
                "PLUGIN_OAUTH_REAUTH_REQUIRED",
                "OAuth provider requires authorization again",
                false,
            ));
        }
        let refresh_token = current.refresh_token.clone().ok_or_else(|| {
            oauth_error(
                "PLUGIN_OAUTH_REAUTH_REQUIRED",
                "OAuth session has no refresh token",
                false,
            )
        })?;
        let client_secret =
            self.required_client_secret(scope, plugin_id, &declaration.id, oauth.client_auth)?;
        let request = OAuthTokenRequest {
            oauth: oauth.clone(),
            grant: OAuthGrant::RefreshToken { refresh_token },
            client_secret,
        };
        let response = self
            .token_call(plugin_id, &declaration.id, request)
            .await
            .map_err(|error| self.transport_error(&key, error))?;
        if scope_generation
            != self
                .scope_generation
                .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err(oauth_error(
                "PLUGIN_OAUTH_CONTEXT_CHANGED",
                "OAuth account scope changed during refresh",
                true,
            ));
        }
        let retry_after = response.retry_after_seconds;
        let view = relay::parse_view(oauth);
        let next =
            match parse_token_response(&view, response, Some(&current), expected_binding.clone()) {
                Ok(next) => next,
                Err(error) if error.code == "PLUGIN_OAUTH_REAUTH_REQUIRED" => {
                    let mut invalid = current;
                    invalid.reauth_required = true;
                    invalid.last_error_code = Some(error.code.to_owned());
                    invalid.generation = invalid.generation.saturating_add(1);
                    invalid.saved_at = crate::credentials::jwt::now_secs();
                    self.persist_session(scope, plugin_id, &declaration.id, &invalid)?;
                    return Err(error);
                }
                Err(error) => {
                    if error.retryable {
                        self.record_backoff(&key, retry_after);
                    }
                    return Err(error);
                }
            };
        let latest = self
            .load_session(scope, plugin_id, &declaration.id)?
            .ok_or_else(|| {
                oauth_error(
                    "PLUGIN_OAUTH_CONTEXT_CHANGED",
                    "OAuth session was removed during refresh",
                    false,
                )
            })?;
        if latest.generation != current.generation {
            if session_usable(&latest, minimum_ttl) {
                return Ok(lease_from_session(latest, true));
            }
            return Err(oauth_error(
                "PLUGIN_OAUTH_CONTEXT_CHANGED",
                "OAuth session changed during refresh",
                true,
            ));
        }
        self.persist_session(scope, plugin_id, &declaration.id, &next)?;
        self.clear_backoff(&key);
        Ok(lease_from_session(next, true))
    }
}
