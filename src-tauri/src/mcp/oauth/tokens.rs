//! 令牌集与客户端注册信息（钥匙串里的 JSON）及令牌 / 注册响应解析。`Debug` 一律打码。

use super::super::constants_oauth::{OAUTH_REFRESH_SKEW_MS, TOKEN_TYPE_BEARER};
use super::safe_error_code;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// `oauth.token`：一整组令牌与刷新所需的端点。refresh token 轮换时整组覆盖写（新组写成功才丢旧组）。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredToken {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_at_ms: Option<i64>,
    #[serde(default)]
    pub scope: Option<String>,
    pub token_endpoint: String,
    #[serde(default)]
    pub revocation_endpoint: Option<String>,
    pub resource: String,
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
    pub issuer: String,
    pub obtained_at_ms: i64,
    /// 上一次刷新请求发出后没拿到响应（可能已在服务器侧轮换）的时间；成功刷新后清空。
    #[serde(default)]
    pub refresh_lost_at_ms: Option<i64>,
}

impl std::fmt::Debug for StoredToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredToken")
            .field("expires_at_ms", &self.expires_at_ms)
            .field("has_refresh", &self.refresh_token.is_some())
            .field("scope", &self.scope)
            .finish_non_exhaustive()
    }
}

impl StoredToken {
    /// 过期前 [`OAUTH_REFRESH_SKEW_MS`] 内（或已过期）需要主动刷新；没给过期时间的不主动刷新。
    pub fn needs_refresh(&self, now_ms: i64) -> bool {
        self.expires_at_ms
            .is_some_and(|at| at.saturating_sub(now_ms) <= OAUTH_REFRESH_SKEW_MS)
    }

    pub fn is_expired(&self, now_ms: i64) -> bool {
        self.expires_at_ms.is_some_and(|at| at <= now_ms)
    }

    /// 访问令牌的摘要：判断「别的调用是不是已经刷新过了」，不保存令牌本身。
    pub fn digest(&self) -> String {
        super::super::sha256_hex(self.access_token.as_bytes())
    }

    /// 刷新 / 换令牌成功后的新一组：响应没给 refresh token 时沿用旧的（RFC 6749 §6），
    /// 没给 scope 时沿用旧的。
    pub fn rotated(&self, response: TokenResponse, now_ms: i64) -> Self {
        Self {
            access_token: response.access_token,
            refresh_token: response
                .refresh_token
                .or_else(|| self.refresh_token.clone()),
            expires_at_ms: response.expires_in_sec.map(|s| now_ms + s * 1000),
            scope: response.scope.or_else(|| self.scope.clone()),
            obtained_at_ms: now_ms,
            refresh_lost_at_ms: None,
            ..self.clone()
        }
    }
}

/// `oauth.client`：动态注册结果。每次登录按本次回调端口重新注册并覆盖。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredClient {
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
    pub redirect_uri: String,
    pub issuer: String,
    pub registered_at_ms: i64,
}

impl std::fmt::Debug for StoredClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoredClient")
            .field("issuer", &self.issuer)
            .field("registered_at_ms", &self.registered_at_ms)
            .finish_non_exhaustive()
    }
}

/// 令牌端点的成功响应（已校验 `token_type` 为 Bearer）。
#[derive(Clone, PartialEq, Eq)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in_sec: Option<i64>,
    pub scope: Option<String>,
}

impl std::fmt::Debug for TokenResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TokenResponse(<redacted>)")
    }
}

/// 令牌端点的结果分类。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenOutcome {
    Token(TokenResponse),
    /// 授权服务器明确拒绝（4xx + `error`）：`invalid_grant` 等，需要重新登录。
    Rejected {
        code: String,
    },
    /// 服务器错误（5xx）：暂时性，不清令牌。
    Unavailable,
    /// 2xx 但不是合法的 Bearer 令牌响应。
    Malformed,
}

fn non_empty(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn expires_in(value: Option<&Value>) -> Option<i64> {
    let seconds = match value? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }?;
    (seconds > 0).then_some(seconds)
}

pub fn parse_token_response(status: u16, body: &[u8]) -> TokenOutcome {
    let json: Option<Value> = serde_json::from_slice(body).ok();
    if (200..300).contains(&status) {
        let Some(json) = json else {
            return TokenOutcome::Malformed;
        };
        let bearer = json
            .get("token_type")
            .and_then(Value::as_str)
            .is_some_and(|t| t.eq_ignore_ascii_case(TOKEN_TYPE_BEARER));
        let Some(access_token) = non_empty(json.get("access_token")).filter(|_| bearer) else {
            return TokenOutcome::Malformed;
        };
        return TokenOutcome::Token(TokenResponse {
            access_token,
            refresh_token: non_empty(json.get("refresh_token")),
            expires_in_sec: expires_in(json.get("expires_in")),
            scope: non_empty(json.get("scope")),
        });
    }
    if (400..500).contains(&status) {
        let code = json
            .as_ref()
            .and_then(|j| j.get("error"))
            .and_then(Value::as_str)
            .map(safe_error_code)
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| format!("http_{status}"));
        return TokenOutcome::Rejected { code };
    }
    TokenOutcome::Unavailable
}

/// 动态注册响应（RFC 7591 §3.2.1）：只取 client_id / client_secret。
pub fn parse_registration(status: u16, body: &[u8]) -> Result<(String, Option<String>), String> {
    let json: Option<Value> = serde_json::from_slice(body).ok();
    if !(200..300).contains(&status) {
        let code = json
            .as_ref()
            .and_then(|j| j.get("error"))
            .and_then(Value::as_str)
            .map(safe_error_code)
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| format!("http_{status}"));
        return Err(code);
    }
    let json = json.ok_or_else(|| "malformed_response".to_owned())?;
    let client_id =
        non_empty(json.get("client_id")).ok_or_else(|| "missing_client_id".to_owned())?;
    Ok((client_id, non_empty(json.get("client_secret"))))
}

#[cfg(test)]
#[path = "tokens_tests.rs"]
mod tests;
