//! 刷新令牌：非中转凭据照旧走 [`OAuthTransport`]；中转凭据改调 UB 的 `relay/refresh`，
//! 结果折成令牌端点的形状交回 `ensure_access_token`（解析、退避、标记重新授权都沿用原路径）。
//!
//! - 成功：200，响应体形状见 [`super::parse_view`]；
//! - 6406：400 + `{"error": "invalid_grant"}`，原路径据此标记 `reauth_required`；
//! - 6405：502，按暂时不可用退避；6404：429 + `Retry-After`；
//! - 6408、强制改密、未登录、未配置、看不懂的结果：[`OAuthTransportErrorKind::Rejected`]，不重试。

use super::http::RelayCall;
use super::wire::{self, RelayError, RelayRefresh};
use super::*;

impl PluginOAuthBroker {
    pub(in crate::plugin::oauth) async fn token_call(
        &self,
        plugin_id: &str,
        credential_id: &str,
        request: OAuthTokenRequest,
    ) -> Result<OAuthTokenHttpResponse, OAuthTransportError> {
        if !is_https_relay(&request.oauth) {
            return self.transport.exchange(request).await;
        }
        let OAuthGrant::RefreshToken { refresh_token } = request.grant else {
            return Err(rejected(RelayError::Invalid(
                "OAuth relay credentials only exchange codes through the relay".into(),
            )));
        };
        let transport = self
            .relay_env()
            .connect()
            .await
            .map_err(|error| OAuthTransportError {
                kind: if error.retryable {
                    OAuthTransportErrorKind::Transient
                } else {
                    OAuthTransportErrorKind::Rejected(error.code)
                },
                message: error.message,
            })?;
        let body = serde_json::json!({
            "plugin_id": plugin_id,
            "credential_id": credential_id,
            "refresh_token": refresh_token,
        });
        let call = RelayCall::post(wire::PATH_REFRESH, body);
        let (status, body, retry_after) = match wire::call::<RelayRefresh>(&*transport, call).await
        {
            Ok(data) => (
                200,
                wire::token_body(&data.token, data.raw_metadata.as_ref(), &data.client_id),
                None,
            ),
            Err(RelayError::UpstreamRejected) => {
                (400, serde_json::json!({"error": "invalid_grant"}), None)
            }
            Err(RelayError::UpstreamFailed) => {
                (502, serde_json::json!({"error": "upstream_failed"}), None)
            }
            Err(RelayError::RateLimited(after)) => {
                (429, serde_json::json!({"error": "rate_limited"}), after)
            }
            Err(RelayError::Unavailable(message)) => {
                return Err(OAuthTransportError {
                    kind: OAuthTransportErrorKind::Transient,
                    message,
                })
            }
            Err(other) => return Err(rejected(other)),
        };
        Ok(OAuthTokenHttpResponse {
            status,
            body,
            retry_after_seconds: retry_after,
        })
    }
}

fn rejected(error: RelayError) -> OAuthTransportError {
    let error = error.into_oauth();
    OAuthTransportError {
        kind: OAuthTransportErrorKind::Rejected(error.code),
        message: error.message,
    }
}
