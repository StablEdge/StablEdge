use super::*;

#[derive(Default)]
pub struct ReqwestOAuthTransport;

impl OAuthTransport for ReqwestOAuthTransport {
    fn exchange<'a>(
        &'a self,
        request: OAuthTokenRequest,
    ) -> OAuthFuture<'a, Result<OAuthTokenHttpResponse, OAuthTransportError>> {
        Box::pin(async move {
            let mut fields = request.oauth.token_params.clone();
            if request.oauth.client_auth != PluginOAuthClientAuth::ClientSecretBasic {
                fields.insert("client_id".to_owned(), request.oauth.client_id.clone());
            }
            match request.grant {
                OAuthGrant::AuthorizationCode {
                    code,
                    code_verifier,
                    redirect_uri,
                } => {
                    fields.insert("grant_type".to_owned(), "authorization_code".to_owned());
                    fields.insert("code".to_owned(), code);
                    fields.insert("code_verifier".to_owned(), code_verifier);
                    fields.insert("redirect_uri".to_owned(), redirect_uri);
                }
                OAuthGrant::RefreshToken { refresh_token } => {
                    fields.insert("grant_type".to_owned(), "refresh_token".to_owned());
                    fields.insert("refresh_token".to_owned(), refresh_token);
                }
            }
            if request.oauth.client_auth == PluginOAuthClientAuth::ClientSecretPost {
                fields.insert(
                    "client_secret".to_owned(),
                    request.client_secret.clone().unwrap_or_default(),
                );
            }

            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(TOKEN_TIMEOUT)
                .build()
                .map_err(|error| OAuthTransportError {
                    kind: OAuthTransportErrorKind::Transient,
                    message: error.to_string(),
                })?;
            let mut outgoing = match request.oauth.token_method {
                PluginOAuthTokenMethod::Get => client.get(&request.oauth.token_endpoint),
                PluginOAuthTokenMethod::Post => client.post(&request.oauth.token_endpoint),
            };
            if request.oauth.client_auth == PluginOAuthClientAuth::ClientSecretBasic {
                outgoing =
                    outgoing.basic_auth(&request.oauth.client_id, request.client_secret.as_deref());
            }
            outgoing = match (
                request.oauth.token_method,
                request.oauth.token_request_encoding,
            ) {
                (PluginOAuthTokenMethod::Get, _) => outgoing.query(&fields),
                (PluginOAuthTokenMethod::Post, PluginOAuthTokenRequestEncoding::Form) => {
                    outgoing.form(&fields)
                }
                (PluginOAuthTokenMethod::Post, PluginOAuthTokenRequestEncoding::Json) => {
                    outgoing.json(&fields)
                }
            };
            let response = outgoing.send().await.map_err(|_| OAuthTransportError {
                kind: OAuthTransportErrorKind::Transient,
                message: "OAuth token request failed".to_owned(),
            })?;
            let status = response.status().as_u16();
            let retry_after_seconds = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok());
            let bytes = response.bytes().await.map_err(|_| OAuthTransportError {
                kind: OAuthTransportErrorKind::Transient,
                message: "OAuth token response read failed".to_owned(),
            })?;
            if bytes.len() > MAX_TOKEN_RESPONSE_BYTES {
                return Err(OAuthTransportError {
                    kind: OAuthTransportErrorKind::InvalidResponse,
                    message: "OAuth token response exceeds 1 MiB".to_owned(),
                });
            }
            let body = serde_json::from_slice(&bytes).map_err(|_| OAuthTransportError {
                kind: OAuthTransportErrorKind::InvalidResponse,
                message: "OAuth token response is not JSON".to_owned(),
            })?;
            Ok(OAuthTokenHttpResponse {
                status,
                body,
                retry_after_seconds,
            })
        })
    }
}
