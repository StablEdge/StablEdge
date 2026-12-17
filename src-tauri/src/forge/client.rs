//! 平台 HTTPS 客户端：协议校验、超时、限流重试与退避、错误分类、脱敏日志。
//!
//! - 只允许 `https://`；`http://` 仅在账号添加时用户明确确认过才放行；
//! - 令牌只在本结构体内存中，`Debug` 不打印；错误消息不带 URL（Gitee 的令牌在查询串里）；
//! - 请求日志只记录方法、主机、路径模板、状态码。

use std::time::Duration;

use reqwest::header::HeaderMap;
use reqwest::Method;
use serde_json::Value;

use super::codes;
use super::constants as c;
use super::types::{ForgeError, ForgeResult};
use crate::security::redaction::redact_and_truncate;

/// 令牌的携带方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthStyle {
    /// `Authorization: Bearer <token>`（GitHub）。
    Bearer,
    /// `PRIVATE-TOKEN: <token>`（GitLab）。
    PrivateToken,
    /// 查询参数 `access_token=<token>`（Gitee）。
    QueryParam,
}

/// 平台响应（已读完 body）。
#[derive(Debug)]
pub struct ApiResponse {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Value,
}

impl ApiResponse {
    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    /// 非 2xx 转成域错误。
    pub fn ok(self) -> ForgeResult<Self> {
        if self.is_success() {
            return Ok(self);
        }
        Err(status_error(self.status, &self.body))
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }
}

/// 绑定到单个账号（API 基址 + 令牌）的客户端。
pub struct ForgeClient {
    http: reqwest::Client,
    api_base: String,
    host: String,
    auth: AuthStyle,
    token: String,
}

impl std::fmt::Debug for ForgeClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ForgeClient")
            .field("api_base", &self.api_base)
            .field("auth", &self.auth)
            .finish_non_exhaustive()
    }
}

impl ForgeClient {
    /// `api_base` 例：`https://api.github.com`、`https://git.corp/api/v4`；测试注入本地地址。
    pub fn new(
        api_base: &str,
        auth: AuthStyle,
        token: String,
        allow_insecure_http: bool,
    ) -> ForgeResult<Self> {
        let parsed = url::Url::parse(api_base)
            .map_err(|_| ForgeError::new(codes::INVALID_INPUT, "平台地址无法解析".into()))?;
        ensure_scheme_allowed(parsed.scheme(), allow_insecure_http)?;
        let host = parsed.host_str().unwrap_or_default().to_string();
        let http = reqwest::Client::builder()
            .timeout(c::REQUEST_TIMEOUT)
            .connect_timeout(c::CONNECT_TIMEOUT)
            .user_agent(c::USER_AGENT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| ForgeError::new(codes::NETWORK, "无法创建网络客户端".into()))?;
        Ok(Self {
            http,
            api_base: api_base.trim_end_matches('/').to_string(),
            host,
            auth,
            token,
        })
    }

    /// GET（网络失败与限流都会重试）。
    pub async fn get(
        &self,
        template: &str,
        path: &str,
        query: &[(&str, &str)],
    ) -> ForgeResult<ApiResponse> {
        self.send(Method::GET, template, path, query, None).await
    }

    /// 发送请求；返回任意 HTTP 状态的响应，调用方决定是否 `.ok()`。
    /// 限流在重试耗尽后返回 `FORGE_RATE_LIMITED`；网络失败返回 `FORGE_NETWORK`。
    pub async fn send(
        &self,
        method: Method,
        template: &str,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> ForgeResult<ApiResponse> {
        let idempotent = method == Method::GET;
        let mut attempt: u32 = 0;
        loop {
            let outcome = self.send_once(&method, path, query, body).await;
            let response = match outcome {
                Ok(response) => response,
                Err(error) => {
                    tracing::warn!(target: c::LOG_TARGET, method = %method, host = %self.host,
                        path = template, "forge request failed: network");
                    if idempotent && error.retryable && attempt < c::MAX_RETRIES {
                        tokio::time::sleep(backoff(attempt)).await;
                        attempt += 1;
                        continue;
                    }
                    return Err(error);
                }
            };
            tracing::info!(target: c::LOG_TARGET, method = %method, host = %self.host,
                path = template, status = response.status, "forge request");
            if !is_rate_limited(response.status, &response.headers) {
                return Ok(response);
            }
            let wait = rate_limit_wait(&response.headers, attempt);
            match wait {
                Some(wait) if attempt < c::MAX_RETRIES => {
                    tokio::time::sleep(wait).await;
                    attempt += 1;
                }
                _ => {
                    return Err(ForgeError::retryable(
                        codes::RATE_LIMITED,
                        "平台限流，请稍后再试".into(),
                    ))
                }
            }
        }
    }

    async fn send_once(
        &self,
        method: &Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
    ) -> ForgeResult<ApiResponse> {
        let url = format!("{}{path}", self.api_base);
        let mut request = self.authorize(self.http.request(method.clone(), url).query(query));
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().await.map_err(network_error)?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let bytes = response.bytes().await.map_err(network_error)?;
        if bytes.len() > c::MAX_RESPONSE_BYTES {
            return Err(ForgeError::new(codes::API_FAILED, "平台响应过大".into()));
        }
        let body = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap_or(Value::Null)
        };
        Ok(ApiResponse {
            status,
            headers,
            body: scrub_value(body, &self.token),
        })
    }

    /// 不解析 JSON 的原始 GET（日志文本、产物下载）：带鉴权、不跟随重定向（平台常 302 到
    /// 签名地址，调用方改用不带令牌的请求去取），超时由调用方按传输大小设置。
    pub async fn get_raw(
        &self,
        template: &str,
        path: &str,
        timeout: Duration,
    ) -> ForgeResult<reqwest::Response> {
        let url = format!("{}{path}", self.api_base);
        let request = self.authorize(self.http.get(url)).timeout(timeout);
        let response = request.send().await.map_err(network_error)?;
        tracing::info!(target: c::LOG_TARGET, method = "GET", host = %self.host,
            path = template, status = response.status().as_u16(), "forge raw request");
        Ok(response)
    }

    /// 把文本里出现的令牌原文替换为掩码（原始响应不经 JSON 清洗）。
    pub fn scrub_text(&self, text: &str) -> String {
        if self.token.is_empty() || !text.contains(&self.token) {
            return text.to_string();
        }
        text.replace(&self.token, &mask_token(&self.token))
    }

    fn authorize(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match self.auth {
            AuthStyle::Bearer => request
                .header(
                    c::HEADER_AUTHORIZATION,
                    format!("{}{}", c::AUTH_BEARER_PREFIX, self.token),
                )
                .header(c::HEADER_ACCEPT, c::GITHUB_ACCEPT)
                .header(c::HEADER_GITHUB_API_VERSION, c::GITHUB_API_VERSION),
            AuthStyle::PrivateToken => request.header(c::HEADER_GITLAB_TOKEN, self.token.as_str()),
            AuthStyle::QueryParam => request.query(&[(c::GITEE_TOKEN_PARAM, self.token.as_str())]),
        }
    }
}

/// 只允许 https；http 需要账号添加时用户确认过。
pub fn ensure_scheme_allowed(scheme: &str, allow_insecure_http: bool) -> ForgeResult<()> {
    if scheme == c::SCHEME_HTTPS || (scheme == c::SCHEME_HTTP && allow_insecure_http) {
        return Ok(());
    }
    Err(ForgeError::new(
        codes::INSECURE_HOST,
        "该主机只能通过明文 http 访问，需要先确认风险".into(),
    ))
}

/// 网络错误不带 URL（Gitee 令牌在查询串）也不带底层描述。
fn network_error(error: reqwest::Error) -> ForgeError {
    let message = if error.is_timeout() {
        "连接平台超时"
    } else if error.is_connect() {
        "无法连接到平台"
    } else {
        "与平台通信失败"
    };
    ForgeError::retryable(codes::NETWORK, message.into())
}

pub fn is_rate_limited(status: u16, headers: &HeaderMap) -> bool {
    if status == c::STATUS_RATE_LIMITED {
        return true;
    }
    if status != c::STATUS_FORBIDDEN {
        return false;
    }
    let exhausted = [c::HEADER_RATE_REMAINING, c::HEADER_GITLAB_RATE_REMAINING]
        .iter()
        .filter_map(|name| headers.get(*name).and_then(|v| v.to_str().ok()))
        .any(|v| v.trim() == c::RATE_REMAINING_EXHAUSTED);
    exhausted || headers.contains_key(c::HEADER_RETRY_AFTER)
}

/// 限流等待：有 `Retry-After` 且超过退避上限时放弃重试（返回 `None`）。
fn rate_limit_wait(headers: &HeaderMap, attempt: u32) -> Option<Duration> {
    let retry_after = headers
        .get(c::HEADER_RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(|secs| secs.saturating_mul(c::MILLIS_PER_SECOND));
    match retry_after {
        Some(ms) if ms > c::BACKOFF_MAX_MS => None,
        Some(ms) => Some(Duration::from_millis(ms)),
        None => Some(backoff(attempt)),
    }
}

fn backoff(attempt: u32) -> Duration {
    let ms = c::BACKOFF_BASE_MS.saturating_mul(1u64 << attempt.min(16));
    Duration::from_millis(ms.min(c::BACKOFF_MAX_MS))
}

/// 非 2xx（且非限流）状态 → 域错误。
pub fn status_error(status: u16, body: &Value) -> ForgeError {
    match status {
        c::STATUS_UNAUTHORIZED => ForgeError::new(codes::TOKEN_INVALID, "令牌无效或已失效".into()),
        c::STATUS_FORBIDDEN => {
            ForgeError::new(codes::SCOPE_MISSING, "令牌权限不足，无法执行该操作".into())
        }
        _ => ForgeError::new(
            codes::API_FAILED,
            format!("平台返回 HTTP {status}: {}", platform_message(body)),
        ),
    }
}

/// 平台错误说明（已在读取时去除令牌，这里再做通用脱敏与截断）。
pub fn platform_message(body: &Value) -> String {
    let raw = body
        .get("message")
        .or_else(|| body.get("error"))
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    redact_and_truncate(raw, c::ERROR_DETAIL_MAX_CHARS)
}

/// 递归把响应里出现的令牌原文替换为掩码（平台偶尔回显请求参数）。
fn scrub_value(value: Value, token: &str) -> Value {
    if token.is_empty() {
        return value;
    }
    match value {
        Value::String(s) if s.contains(token) => {
            Value::String(s.replace(token, &mask_token(token)))
        }
        Value::Array(items) => {
            Value::Array(items.into_iter().map(|v| scrub_value(v, token)).collect())
        }
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, scrub_value(v, token)))
                .collect(),
        ),
        other => other,
    }
}

/// 令牌掩码：前 [`c::TOKEN_MASK_VISIBLE`] 位 + `****`；过短的令牌整体遮蔽。
pub fn mask_token(token: &str) -> String {
    if token.chars().count() < c::TOKEN_MASK_MIN_LEN {
        return c::TOKEN_MASK_SUFFIX.to_string();
    }
    let visible: String = token.chars().take(c::TOKEN_MASK_VISIBLE).collect();
    format!("{visible}{}", c::TOKEN_MASK_SUFFIX)
}
