//! UB 中转接口的路径、数据形状与错误归类（对齐 UB r4 字段表）。
//!
//! 成功：HTTP 2xx 且 `{code: 0, data}`；失败：`{code, message, data: {error, request_id, details}}`，
//! `details` 在 `data` 里面。

use serde::de::DeserializeOwned;

use super::http::{RelayCall, RelayReply, RelayTransport};
use super::*;
use crate::credentials::password_change_required::{HOST_ERROR_CODE, HOST_ERROR_MESSAGE};

pub(super) const PATH_CONFIG: &str = "/plugin-oauth/relay/config";
pub(super) const PATH_BEGIN: &str = "/plugin-oauth/relay/begin";
pub(super) const PATH_EXCHANGE: &str = "/plugin-oauth/relay/exchange";
pub(super) const PATH_REFRESH: &str = "/plugin-oauth/relay/refresh";

const UB_DISABLED: i64 = 6400;
const UB_CLIENT_NOT_FOUND: i64 = 6401;
const UB_RATE_LIMITED: i64 = 6404;
const UB_UPSTREAM_FAILED: i64 = 6405;
const UB_UPSTREAM_REJECTED: i64 = 6406;
const UB_STORE_UNAVAILABLE: i64 = 6407;
const UB_FORBIDDEN: i64 = 6408;

/// `relay/config` 的 `data`。
#[derive(Debug, Clone, Deserialize)]
pub(super) struct RelayConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub redirect_uri: String,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub authorization_endpoint: String,
    #[serde(default)]
    pub pkce: bool,
}

/// `relay/begin` 的 `data`。
#[derive(Debug, Clone, Deserialize)]
pub(super) struct RelayBegin {
    pub expires_in: u64,
}

/// `relay/exchange` 的 `data`：`status` 是 `pending | done | expired | error`。
#[derive(Debug, Clone, Deserialize)]
pub(super) struct RelayExchange {
    pub status: String,
    #[serde(default)]
    pub token: Option<Value>,
    #[serde(default)]
    pub raw_metadata: Option<Value>,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

/// `relay/refresh` 的 `data`。
#[derive(Debug, Clone, Deserialize)]
pub(super) struct RelayRefresh {
    pub token: Value,
    #[serde(default)]
    pub raw_metadata: Option<Value>,
    #[serde(default)]
    pub client_id: String,
}

/// UB 失败的归类（只留宿主要分辨的）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum RelayError {
    /// 6404：限流，`Retry-After` 头或 `details.retry_after_seconds`。
    RateLimited(Option<u64>),
    /// 6408：当前登录方式不能授权第三方。
    Forbidden,
    /// 403 + 强制改密。
    PasswordChange,
    /// 6406：供应商拒绝刷新（宿主让用户重新授权）。
    UpstreamRejected,
    /// 6405：UB 连不上供应商或响应不对。
    UpstreamFailed,
    /// 网络错误、5xx、6407、401。
    Unavailable(String),
    /// 6400、6401，或 config 与清单对不上。
    NotConfigured,
    /// 6402、6403、未知码、响应格式不对。
    Invalid(String),
}

impl RelayError {
    pub(super) fn into_oauth(self) -> PluginOAuthError {
        match self {
            Self::Forbidden => oauth_error(
                CODE_FORBIDDEN,
                "The current sign-in method cannot authorize third-party apps",
                false,
            ),
            Self::PasswordChange => oauth_error(HOST_ERROR_CODE, HOST_ERROR_MESSAGE, false),
            Self::NotConfigured => oauth_error(
                CODE_NOT_CONFIGURED,
                "OAuth relay is not configured for this credential",
                false,
            ),
            Self::UpstreamRejected => oauth_error(
                "PLUGIN_OAUTH_REAUTH_REQUIRED",
                "OAuth provider requires authorization again",
                false,
            ),
            Self::RateLimited(_) | Self::UpstreamFailed | Self::Unavailable(_) => oauth_error(
                "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE",
                "OAuth relay is temporarily unavailable",
                true,
            ),
            Self::Invalid(message) => oauth_error(CODE_FAILED, message, false),
        }
    }
}

/// 发一次请求并解出 `data`。
pub(super) async fn call<T: DeserializeOwned>(
    transport: &dyn RelayTransport,
    request: RelayCall,
) -> Result<T, RelayError> {
    let reply = transport
        .send(request)
        .await
        .map_err(RelayError::Unavailable)?;
    decode(&reply)
}

pub(super) fn decode<T: DeserializeOwned>(reply: &RelayReply) -> Result<T, RelayError> {
    if reply.status == 403
        && crate::credentials::password_change_report::rejected(
            reply.status,
            &String::from_utf8_lossy(&reply.body),
        )
    {
        return Err(RelayError::PasswordChange);
    }
    let envelope: Value = serde_json::from_slice(&reply.body).unwrap_or(Value::Null);
    let code = envelope.get("code").and_then(Value::as_i64);
    if (200..300).contains(&reply.status) && code == Some(0) {
        return envelope
            .get("data")
            .cloned()
            .and_then(|data| serde_json::from_value(data).ok())
            .ok_or_else(|| RelayError::Invalid("OAuth relay response data is malformed".into()));
    }
    let details = envelope.pointer("/data/details");
    Err(match code {
        Some(UB_RATE_LIMITED) => RelayError::RateLimited(reply.retry_after.or_else(|| {
            details
                .and_then(|details| details.get("retry_after_seconds"))
                .and_then(Value::as_u64)
        })),
        Some(UB_FORBIDDEN) => RelayError::Forbidden,
        Some(UB_UPSTREAM_REJECTED) => RelayError::UpstreamRejected,
        Some(UB_UPSTREAM_FAILED) => RelayError::UpstreamFailed,
        Some(UB_DISABLED | UB_CLIENT_NOT_FOUND) => RelayError::NotConfigured,
        Some(UB_STORE_UNAVAILABLE) => RelayError::Unavailable("relay store unavailable".into()),
        _ if reply.status == 429 => RelayError::RateLimited(reply.retry_after),
        _ if reply.status == 401 || reply.status >= 500 => {
            RelayError::Unavailable(format!("OAuth relay returned HTTP {}", reply.status))
        }
        _ => RelayError::Invalid(format!(
            "OAuth relay rejected the request (HTTP {}, code {})",
            reply.status,
            code.map_or_else(|| "none".to_owned(), |code| code.to_string())
        )),
    })
}

/// 中转 `error` 状态的 `error_code` → 宿主错误码。
pub(super) fn exchange_error(error_code: Option<&str>) -> &'static str {
    match error_code {
        Some("access_denied") => "PLUGIN_OAUTH_AUTHORIZATION_REJECTED",
        Some("upstream_unreachable") => "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE",
        Some("upstream_invalid_response") => "PLUGIN_OAUTH_RESPONSE_INVALID",
        _ => "PLUGIN_OAUTH_TOKEN_REJECTED",
    }
}

/// 交给 `parse_token_response` 的响应体（形状见 [`super::parse_view`]）。
pub(super) fn token_body(token: &Value, raw: Option<&Value>, client_id: &str) -> Value {
    let mut body = serde_json::Map::new();
    for field in [
        "access_token",
        "refresh_token",
        "expires_in",
        "token_type",
        "scope",
    ] {
        if let Some(value) = token.get(field).filter(|value| !value.is_null()) {
            body.insert(field.to_owned(), value.clone());
        }
    }
    body.insert("client_id".to_owned(), Value::from(client_id));
    body.insert(
        "raw".to_owned(),
        raw.filter(|raw| raw.is_object())
            .cloned()
            .unwrap_or_else(|| Value::Object(serde_json::Map::new())),
    );
    Value::Object(body)
}

/// `sha256(state)` 的小写十六进制（64 位），交给 `relay/begin`。
pub(super) fn state_hash(state: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(state.as_bytes()))
}
