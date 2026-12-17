//! 中转授权页：核对 UB 配置，拼授权地址。

use super::wire::RelayConfig;
use super::*;

/// UB 的条目要开着，授权页与清单声明的一致，回调地址是 https（调试构建另认 http，对应测试环境）。
pub(super) fn check_config(
    oauth: &PluginOAuthManifest,
    config: &RelayConfig,
) -> Result<(), PluginOAuthError> {
    let not_configured = |message: &str| oauth_error(CODE_NOT_CONFIGURED, message, false);
    if !config.enabled {
        return Err(not_configured(
            "OAuth relay is disabled for this credential",
        ));
    }
    if config.authorization_endpoint.trim_end_matches('/')
        != oauth.authorization_endpoint.trim_end_matches('/')
    {
        return Err(not_configured(
            "OAuth relay authorization endpoint does not match the plugin manifest",
        ));
    }
    if config.client_id.trim().is_empty() || config.client_id.len() > 512 {
        return Err(not_configured("OAuth relay has no client id"));
    }
    let redirect_ok = url::Url::parse(&config.redirect_uri).is_ok_and(|url| {
        (url.scheme() == "https" || (cfg!(debug_assertions) && url.scheme() == "http"))
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
    });
    if !redirect_ok {
        return Err(not_configured("OAuth relay redirect URI is invalid"));
    }
    Ok(())
}

/// 授权页：client id 与回调地址取 UB 的；有 PKCE 才带 challenge。
pub(super) fn relay_authorization_url(
    oauth: &PluginOAuthManifest,
    config: &RelayConfig,
    state: &str,
    verifier: &str,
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
        query.append_pair("client_id", &config.client_id);
        query.append_pair("redirect_uri", &config.redirect_uri);
        query.append_pair("state", state);
        if config.pkce {
            query.append_pair("code_challenge", &pkce_challenge(verifier));
            query.append_pair("code_challenge_method", "S256");
        }
        if !oauth.scopes.is_empty() {
            query.append_pair("scope", &oauth.scopes.join(" "));
        }
        for (name, value) in &oauth.authorization_params {
            query.append_pair(name, value);
        }
    }
    Ok(url.into())
}
