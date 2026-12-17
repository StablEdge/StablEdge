//! 中转的 HTTP 层：生产走 reqwest（租约 Bearer、`X-Request-ID`、禁止重定向、限响应大小），
//! 测试换成脚本化实现。上层只依赖 [`RelayTransport`]。

use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, RETRY_AFTER};

use super::*;
use crate::credentials::CredentialLease;

/// UB 接口前缀（租约里的 `backend_url` 是源站，不带它）。
const API_PREFIX: &str = "/api/v1";
const REQUEST_ID_HEADER: &str = "X-Request-ID";
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
/// UB 的 `raw_metadata` 最多 8 KiB，令牌最多 64 KiB；再大就是不对。
const MAX_REPLY_BYTES: usize = 256 * 1024;

/// 一次 UB 调用：有 `body` 用 POST（JSON），没有用 GET（带 `query`）。路径不含 `/api/v1`。
#[derive(Debug, Clone, PartialEq)]
pub struct RelayCall {
    pub path: &'static str,
    pub query: Vec<(&'static str, String)>,
    pub body: Option<Value>,
}

impl RelayCall {
    pub fn get(path: &'static str, query: Vec<(&'static str, String)>) -> Self {
        Self {
            path,
            query,
            body: None,
        }
    }

    pub fn post(path: &'static str, body: Value) -> Self {
        Self {
            path,
            query: Vec::new(),
            body: Some(body),
        }
    }
}

/// UB 的原始响应。`retry_after` 取自 `Retry-After` 头（秒）。
#[derive(Debug, Clone, PartialEq)]
pub struct RelayReply {
    pub status: u16,
    pub retry_after: Option<u64>,
    pub body: Vec<u8>,
}

pub trait RelayTransport: Send + Sync {
    /// 网络层失败返回 `Err`（不带 URL、不带请求体）。
    fn send(&self, call: RelayCall) -> OAuthFuture<'_, Result<RelayReply, String>>;
}

pub struct ReqwestRelayTransport {
    client: reqwest::Client,
    base_url: String,
}

impl ReqwestRelayTransport {
    pub fn new(lease: &CredentialLease) -> Result<Self, PluginOAuthError> {
        let base = lease.backend_url.trim_end_matches('/');
        if base.is_empty() {
            return Err(oauth_error(
                CODE_NOT_CONFIGURED,
                "Sign-in lease has no UserBackend origin",
                false,
            ));
        }
        let mut bearer = HeaderValue::from_str(&format!("Bearer {}", lease.token))
            .map_err(|_| oauth_error(CODE_FAILED, "Sign-in token is not a valid header", false))?;
        bearer.set_sensitive(true);
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, bearer);
        let client = reqwest::Client::builder()
            .default_headers(headers)
            .timeout(HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| {
                oauth_error(
                    "PLUGIN_OAUTH_TEMPORARILY_UNAVAILABLE",
                    error.without_url().to_string(),
                    true,
                )
            })?;
        Ok(Self {
            client,
            base_url: format!("{base}{API_PREFIX}"),
        })
    }
}

impl RelayTransport for ReqwestRelayTransport {
    fn send(&self, call: RelayCall) -> OAuthFuture<'_, Result<RelayReply, String>> {
        Box::pin(async move {
            let url = format!("{}{}", self.base_url, call.path);
            let mut request = match call.body.as_ref() {
                Some(body) => self.client.post(url).json(body),
                None => self.client.get(url),
            };
            request = request.header(REQUEST_ID_HEADER, uuid::Uuid::new_v4().to_string());
            if !call.query.is_empty() {
                request = request.query(&call.query);
            }
            let mut response = request
                .send()
                .await
                .map_err(|error| error.without_url().to_string())?;
            let status = response.status().as_u16();
            let retry_after = response
                .headers()
                .get(RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.trim().parse().ok());
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|error| error.without_url().to_string())?
            {
                if body.len() + chunk.len() > MAX_REPLY_BYTES {
                    return Err("OAuth relay response is too large".to_owned());
                }
                body.extend_from_slice(&chunk);
            }
            Ok(RelayReply {
                status,
                retry_after,
                body,
            })
        })
    }
}
