//! 设备码与刷新共用的 OAuth 表单请求：`application/x-www-form-urlencoded` + `Accept: application/json`，
//! 带超时、不跟随重定向、不发送 client secret。响应里的令牌只进 [`TokenGrant`]（手写 `Debug`，不打印令牌）。

use serde_json::Value;

use super::constants as oc;
use crate::forge::codes;
use crate::forge::constants as c;
use crate::forge::types::{ForgeError, ForgeResult};

/// 平台签发的一组令牌。
pub struct TokenGrant {
    pub access_token: String,
    /// 只有 OAuth App 开了「Expire user access tokens」时才有。
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
    pub refresh_token_expires_in: Option<u64>,
}

impl std::fmt::Debug for TokenGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenGrant")
            .field("has_refresh_token", &self.refresh_token.is_some())
            .field("expires_in", &self.expires_in)
            .finish_non_exhaustive()
    }
}

/// 令牌端点的答复：拿到令牌，或平台在 `error` 字段里给出的状态（`authorization_pending` 等）。
#[derive(Debug)]
pub enum TokenReply {
    Granted(TokenGrant),
    Error(String),
}

fn network() -> ForgeError {
    ForgeError::retryable(codes::NETWORK, "无法连接 GitHub，请检查网络后重试".into())
}

fn unexpected() -> ForgeError {
    ForgeError::new(codes::API_FAILED, "GitHub 登录接口返回异常".into())
}

/// POST 表单，返回 JSON 体（不论状态码：GitHub 的 OAuth 端点常在 200 里带 `error`）。
pub async fn post_form(base: &str, path: &str, fields: &[(&str, &str)]) -> ForgeResult<Value> {
    let http = reqwest::Client::builder()
        .timeout(oc::REQUEST_TIMEOUT)
        .connect_timeout(oc::CONNECT_TIMEOUT)
        .user_agent(c::USER_AGENT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| network())?;
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let response = http
        .post(url)
        .header(reqwest::header::ACCEPT, oc::ACCEPT_JSON)
        .form(fields)
        .send()
        .await
        .map_err(|_| network())?;
    let status = response.status().as_u16();
    let body = response.bytes().await.map_err(|_| network())?;
    match serde_json::from_slice::<Value>(&body) {
        Ok(value) if value.is_object() => Ok(value),
        // 平台临时故障：按网络错误处理（可重试；设备码轮询会继续）。
        _ if status >= 500 => Err(network()),
        _ => {
            tracing::info!(target: c::LOG_TARGET, stage = "oauth_http", status, "unexpected oauth response");
            Err(unexpected())
        }
    }
}

fn str_field(value: &Value, name: &str) -> Option<String> {
    value
        .get(name)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 数字字段（个别实现会给字符串数字）。
pub fn u64_field(value: &Value, name: &str) -> Option<u64> {
    match value.get(name)? {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// 解析令牌端点的答复。
pub fn parse_token_reply(value: &Value) -> ForgeResult<TokenReply> {
    if let Some(error) = str_field(value, "error") {
        return Ok(TokenReply::Error(error));
    }
    let access_token = str_field(value, "access_token").ok_or_else(unexpected)?;
    Ok(TokenReply::Granted(TokenGrant {
        access_token,
        refresh_token: str_field(value, oc::FIELD_REFRESH_TOKEN),
        expires_in: u64_field(value, "expires_in"),
        refresh_token_expires_in: u64_field(value, "refresh_token_expires_in"),
    }))
}

/// 设备码申请的答复。
pub struct DeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// 解析设备码申请的答复；`error` 为 `device_flow_disabled` 等时返回对应错误。
pub fn parse_device_code(value: &Value) -> ForgeResult<DeviceCode> {
    if let Some(error) = str_field(value, "error") {
        tracing::info!(target: c::LOG_TARGET, stage = "device_code", error = %error, "device code rejected");
        return Err(ForgeError::new(
            codes::NOT_SUPPORTED,
            "GitHub 暂时不能用设备码登录，请改用个人令牌".into(),
        ));
    }
    let device_code = str_field(value, "device_code").ok_or_else(unexpected)?;
    let user_code = str_field(value, "user_code").ok_or_else(unexpected)?;
    let verification_uri = str_field(value, "verification_uri").ok_or_else(unexpected)?;
    Ok(DeviceCode {
        device_code,
        user_code,
        verification_uri,
        expires_in: u64_field(value, "expires_in").unwrap_or(oc::DEFAULT_EXPIRES_IN_SECS),
        interval: u64_field(value, "interval")
            .unwrap_or(oc::MIN_INTERVAL_SECS)
            .max(oc::MIN_INTERVAL_SECS),
    })
}
