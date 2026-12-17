use std::collections::HashSet;

use super::*;

impl PluginManifest {
    pub(super) fn validate_v3_channels(
        &self,
        worker_ids: &HashSet<&str>,
    ) -> Result<(), ManifestError> {
        if self.credentials.len() > 16 {
            return Err(ManifestError::InvalidField("credentials"));
        }
        let mut credential_ids = HashSet::new();
        for credential in &self.credentials {
            let has_net_permission = self.requested_permissions.iter().any(|request| {
                request.worker == credential.worker
                    && matches!(request.permission.as_str(), "net.fetch" | "events.connect")
            });
            let valid_name = !credential.injection.name.is_empty()
                && credential.injection.name.len() <= 64
                && credential.injection.name.chars().all(|character| {
                    character.is_ascii_alphanumeric() || matches!(character, '-' | '_')
                })
                && credential
                    .injection
                    .name
                    .chars()
                    .next()
                    .is_some_and(|character| character.is_ascii_alphabetic());
            let restricted_header = credential.injection.location
                == PluginCredentialLocation::Header
                && matches!(
                    credential.injection.name.to_ascii_lowercase().as_str(),
                    "host" | "content-length" | "connection"
                );
            let origins_valid = !credential.allowed_origins.is_empty()
                && credential.allowed_origins.len() <= 32
                && credential.allowed_origins.iter().all(|origin| {
                    url::Url::parse(origin).is_ok_and(|url| {
                        url.scheme() == "https"
                            && url.host_str().is_some()
                            && url.username().is_empty()
                            && url.password().is_none()
                            && url.path() == "/"
                            && url.query().is_none()
                            && url.fragment().is_none()
                    })
                });
            let oauth_valid = match credential.kind {
                PluginCredentialKind::Static => credential.oauth2.is_none(),
                PluginCredentialKind::Oauth2 => {
                    credential.oauth2.as_ref().is_some_and(valid_oauth_manifest)
                }
            };
            if !valid_local_id(&credential.id)
                || !credential_ids.insert(credential.id.as_str())
                || credential.label.trim().is_empty()
                || credential.label.chars().count() > 80
                || !worker_ids.contains(credential.worker.as_str())
                || !has_net_permission
                || !valid_name
                || restricted_header
                || credential.injection.prefix.len() > 64
                || credential
                    .injection
                    .prefix
                    .chars()
                    .any(|character| matches!(character, '\r' | '\n'))
                || !origins_valid
                || !oauth_valid
            {
                return Err(ManifestError::InvalidField("credentials"));
            }
        }
        if self.event_channels.len() > 16 {
            return Err(ManifestError::InvalidField("event_channels"));
        }
        let mut event_channel_ids = HashSet::new();
        for channel in &self.event_channels {
            let Ok(url) = url::Url::parse(&channel.url) else {
                return Err(ManifestError::InvalidField("event_channels"));
            };
            let secure_scheme = match channel.kind {
                PluginEventChannelKind::Sse => url.scheme() == "https",
                PluginEventChannelKind::Websocket | PluginEventChannelKind::Webhook => {
                    url.scheme() == "wss"
                }
            };
            let local_development = matches!(url.scheme(), "http" | "ws")
                && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1"));
            let has_permission = self.requested_permissions.iter().any(|request| {
                request.worker == channel.worker && request.permission == "events.connect"
            });
            let credentials_valid = channel.credential_refs.len() <= 8
                && channel.credential_refs.iter().collect::<HashSet<_>>().len()
                    == channel.credential_refs.len()
                && channel.credential_refs.iter().all(|credential_id| {
                    self.credentials.iter().any(|credential| {
                        credential.id == *credential_id && credential.worker == channel.worker
                    })
                });
            let protocols_valid = channel.protocols.len() <= 8
                && channel.protocols.iter().all(|protocol| {
                    !protocol.is_empty()
                        && protocol.len() <= 64
                        && protocol.chars().all(|character| {
                            character.is_ascii_alphanumeric()
                                || matches!(character, '-' | '_' | '.' | '+')
                        })
                });
            if !valid_local_id(&channel.id)
                || !event_channel_ids.insert(channel.id.as_str())
                || !worker_ids.contains(channel.worker.as_str())
                || !valid_operation(&channel.operation)
                || !has_permission
                || !(secure_scheme || local_development)
                || url.username() != ""
                || url.password().is_some()
                || url.fragment().is_some()
                || !credentials_valid
                || !protocols_valid
                || (channel.kind == PluginEventChannelKind::Sse && !channel.protocols.is_empty())
            {
                return Err(ManifestError::InvalidField("event_channels"));
            }
        }
        Ok(())
    }
}

fn valid_oauth_manifest(oauth: &PluginOAuthManifest) -> bool {
    const RESERVED_AUTH_PARAMS: &[&str] = &[
        "client_id",
        "redirect_uri",
        "response_type",
        "scope",
        "state",
        "code_challenge",
        "code_challenge_method",
        "client_secret",
    ];
    const RESERVED_TOKEN_PARAMS: &[&str] = &[
        "client_id",
        "client_secret",
        "code",
        "code_verifier",
        "grant_type",
        "redirect_uri",
        "refresh_token",
    ];
    let relay = oauth.callback_mode == PluginOAuthCallbackMode::HttpsRelay;
    super::validate_oauth_relay::valid_relay_fields(oauth)
        && valid_https_endpoint(&oauth.authorization_endpoint)
        && valid_https_endpoint(&oauth.token_endpoint)
        && oauth
            .revoke_endpoint
            .as_deref()
            .is_none_or(valid_https_endpoint)
        && (relay || !oauth.client_id.trim().is_empty())
        && oauth.client_id.len() <= 512
        && oauth.scopes.len() <= 64
        && oauth.scopes.iter().all(|scope| {
            !scope.trim().is_empty() && scope.len() <= 256 && !scope.chars().any(char::is_control)
        })
        && !(oauth.token_method == PluginOAuthTokenMethod::Get
            && oauth.token_request_encoding == PluginOAuthTokenRequestEncoding::Json)
        && valid_oauth_params(&oauth.authorization_params, RESERVED_AUTH_PARAMS)
        && valid_oauth_params(&oauth.token_params, RESERVED_TOKEN_PARAMS)
        && valid_json_pointer(&oauth.response.access_token, false)
        && valid_json_pointer(&oauth.response.refresh_token, true)
        && valid_json_pointer(&oauth.response.expires_in, true)
        && valid_json_pointer(&oauth.response.token_type, true)
        && valid_json_pointer(&oauth.response.error, true)
        && valid_json_pointer(&oauth.response.error_description, true)
        && oauth.response.metadata.len() <= 16
        && oauth
            .response
            .metadata
            .iter()
            .all(|(name, pointer)| valid_local_id(name) && valid_json_pointer(pointer, false))
}

fn valid_https_endpoint(value: &str) -> bool {
    value.len() <= 2048
        && url::Url::parse(value).is_ok_and(|url| {
            url.scheme() == "https"
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        })
}

fn valid_operation(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}

fn valid_oauth_params(
    params: &std::collections::BTreeMap<String, String>,
    reserved: &[&str],
) -> bool {
    params.len() <= 32
        && params.iter().all(|(name, value)| {
            !reserved
                .iter()
                .any(|reserved| name.eq_ignore_ascii_case(reserved))
                && !name.is_empty()
                && name.len() <= 64
                && name.chars().all(|character| {
                    character.is_ascii_alphanumeric() || matches!(character, '_' | '-')
                })
                && value.len() <= 1024
                && !value.chars().any(char::is_control)
        })
}

fn valid_json_pointer(value: &str, allow_empty: bool) -> bool {
    (allow_empty && value.is_empty())
        || (value.len() <= 256
            && value.starts_with('/')
            && !value.chars().any(char::is_control)
            && value.as_bytes().iter().enumerate().all(|(index, byte)| {
                *byte != b'~'
                    || value
                        .as_bytes()
                        .get(index + 1)
                        .is_some_and(|next| *next == b'0' || *next == b'1')
            }))
}
