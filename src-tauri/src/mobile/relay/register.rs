//! 注册 rv_id（relay-service.md §4.1）：`POST /v1/rv/register`，无签名。
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::codes::{MOBILE_RELAY_REGISTER_FAILED, MOBILE_RELAY_URL_INVALID};
use super::constants::{
    CONTENT_TYPE_JSON, HTTP_TIMEOUT_SECS, PATH_RV_REGISTER, REGISTER_BODY, RV_ID_PREFIX,
};
use super::dial::Endpoint;
use super::sign::{decode_key, mask};

/// 注册结果；`rv_secret` 是机密，只进 vault，日志一律 [`mask`]。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Registration {
    pub rv_id: String,
    pub rv_secret: String,
    pub kv: u32,
}

impl std::fmt::Debug for Registration {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Registration")
            .field("rv_id", &mask(&self.rv_id))
            .field("rv_secret", &mask(&self.rv_secret))
            .field("kv", &self.kv)
            .finish()
    }
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum RegisterError {
    #[error("relay url invalid")]
    BadUrl,
    #[error("register rejected: http {0}")]
    Http(u16),
    #[error("register network error: {0}")]
    Network(String),
    #[error("register response malformed")]
    Malformed,
}

impl RegisterError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::BadUrl => MOBILE_RELAY_URL_INVALID,
            _ => MOBILE_RELAY_REGISTER_FAILED,
        }
    }
}

/// 中转请求共用的 HTTP 客户端（注册、推送）。
pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .build()
        .unwrap_or_default()
}

/// 校验注册响应：rv_id 前缀 `r_`，rv_secret 能严格解出 32 字节。
pub fn validate(registration: &Registration) -> bool {
    registration.rv_id.starts_with(RV_ID_PREFIX) && decode_key(&registration.rv_secret).is_some()
}

pub async fn register(client: &reqwest::Client, base: &str) -> Result<Registration, RegisterError> {
    let base = base.trim_end_matches('/');
    Endpoint::parse(base).ok_or(RegisterError::BadUrl)?;
    let response = client
        .post(format!("{base}{PATH_RV_REGISTER}"))
        .header(reqwest::header::CONTENT_TYPE, CONTENT_TYPE_JSON)
        .body(REGISTER_BODY)
        .send()
        .await
        .map_err(|error| RegisterError::Network(error.without_url().to_string()))?;
    if !response.status().is_success() {
        return Err(RegisterError::Http(response.status().as_u16()));
    }
    let registration: Registration = response
        .json()
        .await
        .map_err(|_| RegisterError::Malformed)?;
    if !validate(&registration) {
        return Err(RegisterError::Malformed);
    }
    tracing::info!(registration = ?registration, "mobile relay registered");
    Ok(registration)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile::relay::sign::b64u;

    fn sample(rv_id: &str, secret: String) -> Registration {
        Registration {
            rv_id: rv_id.into(),
            rv_secret: secret,
            kv: 1,
        }
    }

    #[test]
    fn validate_checks_prefix_and_secret_and_debug_masks() {
        let good = sample("r_abcdefgh", b64u(&[9u8; 32]));
        assert!(validate(&good));
        assert!(!validate(&sample("x_abcdefgh", b64u(&[9u8; 32]))));
        assert!(!validate(&sample("r_abcdefgh", b64u(&[9u8; 16]))));
        let debug = format!("{good:?}");
        assert!(!debug.contains(&good.rv_secret));
        assert_eq!(RegisterError::BadUrl.code(), MOBILE_RELAY_URL_INVALID);
        assert_eq!(
            RegisterError::Http(429).code(),
            MOBILE_RELAY_REGISTER_FAILED
        );
    }

    #[tokio::test]
    async fn register_rejects_non_https_without_network() {
        let client = http_client();
        let error = register(&client, "http://relay.example.com")
            .await
            .unwrap_err();
        assert_eq!(error, RegisterError::BadUrl);
    }
}
