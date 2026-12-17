//! 任务图 HTTP 节点的受控出站通道本体：图形版命令 `flow_http_request`（[`super::flow_http`]）
//! 与宿主任务引擎的 http_request 节点共用；两种构建都编。
//!
//! 只放行 http/https；超时夹在 [`MIN_TIMEOUT_SECS`, `MAX_TIMEOUT_SECS`]；响应体最多读
//! [`MAX_RESPONSE_BYTES`]，超出截断并标记。取消即丢弃返回的 future。

use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::commands::error::{CommandResult, SerializableError};

pub const MIN_TIMEOUT_SECS: u64 = 1;
pub const MAX_TIMEOUT_SECS: u64 = 120;
pub const DEFAULT_TIMEOUT_SECS: u32 = 30;
pub const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const SCHEME_HTTP: &str = "http";
const SCHEME_HTTPS: &str = "https";
pub const FLOW_HTTP_CLIENT_FAILED: &str = "FLOW_HTTP_CLIENT_FAILED";
pub const FLOW_HTTP_REQUEST_FAILED: &str = "FLOW_HTTP_REQUEST_FAILED";
pub const FLOW_HTTP_READ_FAILED: &str = "FLOW_HTTP_READ_FAILED";

#[derive(Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FlowHttpRequestInput {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub timeout_secs: Option<u32>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FlowHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub truncated: bool,
}

/// 发一次请求并读回（截断后的）响应。
pub async fn send(input: FlowHttpRequestInput) -> CommandResult<FlowHttpResponse> {
    let parsed = reqwest::Url::parse(input.url.trim())
        .map_err(|err| SerializableError::validation(format!("HTTP URL 无效: {err}")))?;
    if !matches!(parsed.scheme(), SCHEME_HTTP | SCHEME_HTTPS) {
        return Err(SerializableError::validation(
            "HTTP 节点仅允许 http/https URL",
        ));
    }

    let method = reqwest::Method::from_bytes(input.method.trim().as_bytes())
        .map_err(|_| SerializableError::validation("HTTP method 无效"))?;
    let timeout = u64::from(input.timeout_secs.unwrap_or(DEFAULT_TIMEOUT_SECS))
        .clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout))
        .build()
        .map_err(|err| SerializableError::internal(FLOW_HTTP_CLIENT_FAILED, err))?;
    let mut request = client.request(method, parsed);
    for (name, value) in input.headers {
        let name = reqwest::header::HeaderName::from_bytes(name.trim().as_bytes())
            .map_err(|_| SerializableError::validation("HTTP header 名称无效"))?;
        let value = reqwest::header::HeaderValue::from_str(&value)
            .map_err(|_| SerializableError::validation("HTTP header 值无效"))?;
        request = request.header(name, value);
    }
    if !input.body.is_empty() {
        request = request.body(input.body);
    }

    let mut response = request
        .send()
        .await
        .map_err(|err| SerializableError::retryable(FLOW_HTTP_REQUEST_FAILED, err.to_string()))?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_string(),
                value.to_str().unwrap_or_default().to_string(),
            )
        })
        .collect();
    let mut bytes = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| SerializableError::retryable(FLOW_HTTP_READ_FAILED, err.to_string()))?
    {
        let remaining = MAX_RESPONSE_BYTES.saturating_sub(bytes.len());
        if chunk.len() > remaining {
            bytes.extend_from_slice(&chunk[..remaining]);
            truncated = true;
            break;
        }
        bytes.extend_from_slice(&chunk);
    }

    Ok(FlowHttpResponse {
        status,
        headers,
        body: String::from_utf8_lossy(&bytes).into_owned(),
        truncated,
    })
}
