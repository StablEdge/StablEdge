use super::*;

pub(super) fn parse_token_response(
    oauth: &PluginOAuthManifest,
    response: OAuthTokenHttpResponse,
    previous: Option<&PluginOAuthSession>,
    binding_hash: String,
) -> Result<PluginOAuthSession, PluginOAuthError> {
    let provider_error = pointer_string(&response.body, &oauth.response.error);
    if !(200..300).contains(&response.status) || provider_error.is_some() {
        let error_code = provider_error.unwrap_or_else(|| format!("http_{}", response.status));
        if error_code == "invalid_grant" {
            return Err(oauth_error(
                "PLUGIN_OAUTH_REAUTH_REQUIRED",
                "OAuth provider requires authorization again",
                false,
            ));
        }
        let retryable = response.status == 429 || response.status >= 500;
        return Err(oauth_error(
            if retryable {
                "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE"
            } else {
                "PLUGIN_OAUTH_TOKEN_REJECTED"
            },
            "OAuth provider rejected the token request",
            retryable,
        ));
    }
    let access_token = pointer_string(&response.body, &oauth.response.access_token)
        .filter(|value| !value.is_empty() && value.len() <= MAX_OAUTH_TOKEN_BYTES)
        .ok_or_else(|| {
            oauth_error(
                "PLUGIN_OAUTH_RESPONSE_INVALID",
                "OAuth response is missing access token",
                false,
            )
        })?;
    let new_refresh_token = pointer_string(&response.body, &oauth.response.refresh_token);
    if new_refresh_token
        .as_ref()
        .is_some_and(|value| value.len() > MAX_OAUTH_TOKEN_BYTES)
    {
        return Err(oauth_error(
            "PLUGIN_OAUTH_RESPONSE_INVALID",
            "OAuth refresh token exceeds the allowed size",
            false,
        ));
    }
    let refresh_token = new_refresh_token
        .filter(|value| !value.is_empty())
        .or_else(|| previous.and_then(|session| session.refresh_token.clone()));
    let now = crate::credentials::jwt::now_secs();
    let expires_at = pointer_i64(&response.body, &oauth.response.expires_in)
        .map(|seconds| now.saturating_add(seconds.max(0)))
        .or_else(|| {
            let value = crate::credentials::jwt::expires_at(&access_token);
            (value > 0).then_some(value)
        });
    let metadata = oauth
        .response
        .metadata
        .iter()
        .filter_map(|(name, pointer)| {
            pointer_string(&response.body, pointer)
                .filter(|value| value.len() <= 4096)
                .map(|value| (name.clone(), value))
        })
        .collect();
    Ok(PluginOAuthSession {
        version: OAUTH_SESSION_VERSION,
        generation: previous.map_or(1, |session| session.generation.saturating_add(1)),
        binding_hash,
        access_token,
        refresh_token,
        token_type: pointer_string(&response.body, &oauth.response.token_type)
            .filter(|value| !value.is_empty()),
        expires_at,
        saved_at: now,
        reauth_required: false,
        last_error_code: None,
        metadata,
    })
}

pub(super) fn pointer_string(body: &Value, pointer: &str) -> Option<String> {
    if pointer.is_empty() {
        return None;
    }
    body.pointer(pointer).and_then(|value| match value {
        Value::String(value) => Some(value.clone()),
        Value::Number(value) => Some(value.to_string()),
        _ => None,
    })
}

pub(super) fn pointer_i64(body: &Value, pointer: &str) -> Option<i64> {
    if pointer.is_empty() {
        return None;
    }
    body.pointer(pointer).and_then(|value| match value {
        Value::Number(value) => value
            .as_i64()
            .or_else(|| value.as_u64().map(|value| value as i64)),
        Value::String(value) => value.parse().ok(),
        _ => None,
    })
}

pub(super) fn session_usable(session: &PluginOAuthSession, minimum_ttl: i64) -> bool {
    !session.reauth_required
        && !session.access_token.is_empty()
        && session.expires_at.is_none_or(|expires_at| {
            expires_at.saturating_sub(crate::credentials::jwt::now_secs()) >= minimum_ttl
        })
}

pub(super) fn lease_from_session(
    session: PluginOAuthSession,
    _refreshed: bool,
) -> PluginOAuthLease {
    PluginOAuthLease {
        access_token: session.access_token,
    }
}

pub(super) fn slot_key(
    scope: &AccountScopeSnapshot,
    plugin_id: &str,
    credential_id: &str,
) -> OAuthSlotKey {
    OAuthSlotKey {
        tenant_id: scope.tenant_id.clone(),
        user_hash: scope.user_hash.clone(),
        plugin_id: plugin_id.to_owned(),
        credential_id: credential_id.to_owned(),
    }
}

pub(super) fn credential_binding_hash(declaration: &PluginCredentialManifest) -> String {
    use sha2::{Digest, Sha256};
    let value = serde_json::json!({
        "id": declaration.id,
        "kind": declaration.kind,
        "worker": declaration.worker,
        "allowed_origins": declaration.allowed_origins,
        "injection": declaration.injection,
        "oauth2": declaration.oauth2,
    });
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}

pub fn session_slot(credential_id: &str) -> String {
    format!("{credential_id}:oauth_session")
}

pub fn client_secret_slot(credential_id: &str) -> String {
    format!("{credential_id}:client_secret")
}

pub(super) fn keyring_error(error: impl std::fmt::Display) -> PluginOAuthError {
    oauth_error(
        "PLUGIN_OAUTH_KEYRING_FAILED",
        format!("OS keyring operation failed: {error}"),
        false,
    )
}

pub(super) fn oauth_error(
    code: &'static str,
    message: impl Into<String>,
    retryable: bool,
) -> PluginOAuthError {
    PluginOAuthError {
        code,
        message: message.into(),
        retryable,
    }
}

pub fn random_urlsafe(byte_len: usize) -> String {
    use rand::RngCore;
    let mut bytes = vec![0_u8; byte_len];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub fn pkce_challenge(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn authorization_url(
    oauth: &PluginOAuthManifest,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String, PluginOAuthError> {
    let mut url = url::Url::parse(&oauth.authorization_endpoint).map_err(|_| {
        oauth_error(
            "PLUGIN_OAUTH_MANIFEST_INVALID",
            "OAuth authorization endpoint is invalid",
            false,
        )
    })?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", &oauth.client_id);
        query.append_pair("redirect_uri", redirect_uri);
        query.append_pair("state", state);
        query.append_pair("code_challenge", challenge);
        query.append_pair("code_challenge_method", "S256");
        if !oauth.scopes.is_empty() {
            query.append_pair("scope", &oauth.scopes.join(" "));
        }
        for (name, value) in &oauth.authorization_params {
            query.append_pair(name, value);
        }
    }
    Ok(url.into())
}

pub(super) fn validate_callback_target(
    callback: &url::Url,
    expected_redirect: &str,
) -> Result<(), PluginOAuthError> {
    let expected = url::Url::parse(expected_redirect).map_err(|_| {
        oauth_error(
            "PLUGIN_OAUTH_CALLBACK_INVALID",
            "Stored OAuth redirect URI is invalid",
            false,
        )
    })?;
    if callback.scheme() != expected.scheme()
        || callback.host_str() != expected.host_str()
        || callback.port_or_known_default() != expected.port_or_known_default()
        || callback.path() != expected.path()
        || !callback.username().is_empty()
        || callback.password().is_some()
        || callback.fragment().is_some()
    {
        return Err(oauth_error(
            "PLUGIN_OAUTH_CALLBACK_INVALID",
            "OAuth callback target does not match the pending redirect URI",
            false,
        ));
    }
    Ok(())
}
