//! 宿主转发 `login` / `change_password` / `logout`：注入 `X-Device-Trust`、收下新凭证、剔除后交还前端。
//!
//! 拆成 [`prepare`]（纯计算：url、body、请求头）→ 网络 → [`settle`]（落 keyring、剔除字段）三段，
//! 前后两段不碰网络，单测直接覆盖；中间的网络段与 `userbackend.rs` 同样薄。

use super::body::{is_success, login_user, take_issued};
use super::keys::normalize_origin;
use super::types::{DeviceTrustOp, DeviceTrustOpRequest, DeviceTrustOpResponse};
use super::vault::{forget, header_value, remember, AccountRef, TrustVault};
use super::{DEVICE_TRUST_HEADER, DEVICE_TRUST_REQUEST_SENTINEL};
use crate::credentials::origin_allowlist::is_registered_ub_origin;
use serde_json::{Map, Value};
use std::sync::OnceLock;
use std::time::Duration;

/// 与 `userbackend.rs` 的宿主客户端同一组超时：交互式登录宁可超时报网络错，也不能无限转圈。
const REQUEST_TIMEOUT_SECS: u64 = 15;
const CONNECT_TIMEOUT_SECS: u64 = 8;
/// UB op 分发路径（拼在 base URL 后）。
const USERS_PATH: &str = "/users";
/// 请求体里的 op 字段名。
const OP_FIELD: &str = "op";
/// 桌面绝不发送的字段（0.4.0 起；发了会触发 UB 实名门禁 4506）。宿主兜底剔除。
pub(super) const FORBIDDEN_CLIENT_TYPE_FIELD: &str = "client_type";
/// 请求体里的登录名、refresh token 字段。
const LOGIN_NAME_FIELD: &str = "username";
const REFRESH_TOKEN_FIELD: &str = "refresh_token";
const CLIENT_PLATFORM_HEADER: &str = "X-Client-Platform";
const CLIENT_PLATFORM_VALUE: &str = "stabledge-desktop";
const DEVICE_ID_HEADER: &str = "X-Device-Id";
const AUTHORIZATION_HEADER: &str = "Authorization";
const BEARER_PREFIX: &str = "Bearer ";
const RETRY_AFTER_HEADER: &str = "retry-after";
const REQUEST_ID_HEADER: &str = "x-request-id";
/// base URL 无法解析成 http(s) 源站、或不是已登记 UB 源站时的网络错误说明（与前端 / `userbackend.rs` 同一句）。
const ROUTE_UNAVAILABLE: &str = "backend route unavailable";

/// 准备好的一次调用。`headers` 里可能有凭证原值，因此不派生 `Debug`。
pub(super) struct Prepared {
    pub op: DeviceTrustOp,
    pub origin: String,
    pub url: String,
    pub body: Value,
    pub headers: Vec<(&'static str, String)>,
    /// 改密 / 登出定位凭证用的账号。
    pub user_uuid: Option<String>,
    /// 登录时用户输入的登录名（写别名用）。
    pub login_name: Option<String>,
    /// 不带 refresh_token 的 logout = 全部设备登出（契约 §7）。
    pub logout_all: bool,
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// 计算请求：规范源站、拼 body（剔除 `client_type`）、决定带哪些头。
pub(super) fn prepare(
    vault: &dyn TrustVault,
    request: DeviceTrustOpRequest,
    fallback_user_uuid: Option<String>,
) -> Result<Prepared, String> {
    let origin = normalize_origin(&request.base_url).ok_or(ROUTE_UNAVAILABLE)?;
    let mut fields = match request.payload {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    fields.remove(FORBIDDEN_CLIENT_TYPE_FIELD);
    fields.insert(
        OP_FIELD.to_string(),
        Value::String(request.op.wire_name().to_string()),
    );

    let user_uuid = non_empty(request.user_uuid.as_deref()).or(fallback_user_uuid);
    let login_name = non_empty(fields.get(LOGIN_NAME_FIELD).and_then(Value::as_str));
    let logout_all = request.op == DeviceTrustOp::Logout
        && non_empty(fields.get(REFRESH_TOKEN_FIELD).and_then(Value::as_str)).is_none();

    let mut headers = vec![(CLIENT_PLATFORM_HEADER, CLIENT_PLATFORM_VALUE.to_string())];
    if let Some(token) = non_empty(request.token.as_deref()) {
        headers.push((AUTHORIZATION_HEADER, format!("{BEARER_PREFIX}{token}")));
    }
    if let Some(device_id) = non_empty(request.device_id.as_deref()) {
        headers.push((DEVICE_ID_HEADER, device_id));
    }
    if request.op.carries_trust() {
        let account = match request.op {
            DeviceTrustOp::Login => login_name.as_deref().map(AccountRef::LoginName),
            _ => user_uuid.as_deref().map(AccountRef::UserUuid),
        };
        let value = header_value(vault, &origin, account);
        let present = value != DEVICE_TRUST_REQUEST_SENTINEL;
        tracing::info!(
            op = request.op.wire_name(),
            credential_present = present,
            "device trust header attached"
        );
        headers.push((DEVICE_TRUST_HEADER, value));
    }

    Ok(Prepared {
        op: request.op,
        url: format!(
            "{}{USERS_PATH}",
            request.base_url.trim().trim_end_matches('/')
        ),
        origin,
        body: Value::Object(fields),
        headers,
        user_uuid,
        login_name,
        logout_all,
    })
}

/// 收尾：成功时按 op 写入 / 删除凭证；无论成败都从 body 里剔除凭证字段。
pub(super) fn settle(
    vault: &dyn TrustVault,
    prepared: &Prepared,
    http_status: u16,
    body: Option<Value>,
) -> Option<Value> {
    let mut body = body?;
    let issued = take_issued(&mut body);
    if !is_success(http_status, &body) {
        return Some(body);
    }
    match prepared.op {
        DeviceTrustOp::Login => match (issued, login_user(&body)) {
            (Some(issued), (Some(uuid), username)) => {
                let names: Vec<&str> = [prepared.login_name.as_deref(), username.as_deref()]
                    .into_iter()
                    .flatten()
                    .collect();
                remember(vault, &prepared.origin, &uuid, &names, issued);
            }
            (Some(_), (None, _)) => {
                tracing::warn!("device trust: credential issued without user uuid, not stored")
            }
            (None, _) => tracing::info!("device trust: login response carries no credential"),
        },
        DeviceTrustOp::ChangePassword => {
            if let (Some(issued), Some(uuid)) = (issued, prepared.user_uuid.as_deref()) {
                remember(vault, &prepared.origin, uuid, &[], issued);
            }
        }
        DeviceTrustOp::Logout => {
            if let (true, Some(uuid)) = (prepared.logout_all, prepared.user_uuid.as_deref()) {
                forget(vault, &prepared.origin, uuid);
            }
        }
    }
    Some(body)
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
            .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
            .build()
            .unwrap_or_default()
    })
}

fn header_text(headers: &reqwest::header::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
}

/// 转发一次 op。永不返回错误：网络层失败放进 `network_error`，凭证读写失败只记日志。
///
/// 源站不在服务器表登记的 UB 源站里时（Q-104，`origin_allowlist`）先拒：不读 keyring、不发请求。
pub async fn relay(
    vault: &dyn TrustVault,
    request: DeviceTrustOpRequest,
    fallback_user_uuid: Option<String>,
) -> DeviceTrustOpResponse {
    if !is_registered_ub_origin(&request.base_url) {
        tracing::warn!("device trust relay refused: base url is not a registered UB origin");
        return DeviceTrustOpResponse::network(ROUTE_UNAVAILABLE);
    }
    let prepared = match prepare(vault, request, fallback_user_uuid) {
        Ok(prepared) => prepared,
        Err(message) => return DeviceTrustOpResponse::network(message),
    };
    let mut builder = client().post(&prepared.url).json(&prepared.body);
    for (name, value) in &prepared.headers {
        builder = builder.header(*name, value);
    }
    let response = match builder.send().await {
        Ok(response) => response,
        Err(error) => return DeviceTrustOpResponse::network(error.to_string()),
    };
    let http_status = response.status().as_u16();
    let retry_after = header_text(response.headers(), RETRY_AFTER_HEADER);
    let request_id = header_text(response.headers(), REQUEST_ID_HEADER);
    let raw = match response.text().await {
        Ok(raw) => raw,
        Err(error) => return DeviceTrustOpResponse::network(error.to_string()),
    };
    let parsed = serde_json::from_str::<Value>(&raw).ok();
    DeviceTrustOpResponse {
        http_status,
        body: settle(vault, &prepared, http_status, parsed),
        retry_after,
        request_id,
        network_error: None,
    }
}
