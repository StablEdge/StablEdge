//! 从 UB 响应 body 里取出受信设备凭证、判定成败、读登录用户。
//!
//! 剔除是无条件的：不管成功失败、字段在 `data` 里还是（无包络的）顶层，交给前端之前都删掉，
//! 前端永远看不到凭证原值。

use super::{RESPONSE_EXPIRES_FIELD, RESPONSE_TOKEN_FIELD};
use crate::credentials::userbackend::code;
use serde_json::{Map, Value};

/// UB 包络字段名（契约 `{code, message, data}`）。
const ENVELOPE_CODE_FIELD: &str = "code";
const ENVELOPE_DATA_FIELD: &str = "data";
/// 登录响应 `data.user` 及其字段。
const LOGIN_USER_FIELD: &str = "user";
const LOGIN_USER_UUID_FIELD: &str = "uuid";
const LOGIN_USER_NAME_FIELD: &str = "username";

/// UB 下发的一张新凭证。
#[derive(Clone, PartialEq, Eq)]
pub struct Issued {
    pub token: String,
    pub expires_at: Option<String>,
}

/// 只打印有无，绝不打印原值。
impl std::fmt::Debug for Issued {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Issued")
            .field("token", &"<redacted>")
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

fn take_from(map: &mut Map<String, Value>) -> Option<Issued> {
    let token = map.remove(RESPONSE_TOKEN_FIELD);
    let expires_at = map.remove(RESPONSE_EXPIRES_FIELD);
    let token = token?.as_str()?.trim().to_string();
    if token.is_empty() {
        return None;
    }
    Some(Issued {
        token,
        expires_at: expires_at.and_then(|v| v.as_str().map(str::to_string)),
    })
}

/// 删掉 body 里（`data` 与顶层）的凭证字段，返回取到的新凭证（`data` 优先）。
pub fn take_issued(body: &mut Value) -> Option<Issued> {
    let from_data = body
        .get_mut(ENVELOPE_DATA_FIELD)
        .and_then(Value::as_object_mut)
        .and_then(take_from);
    let from_top = body.as_object_mut().and_then(take_from);
    from_data.or(from_top)
}

/// 业务成功：HTTP 2xx 且（`code` 为 0 或没有 `code`——与前端 `unwrapEnvelope` 同口径）。
pub fn is_success(http_status: u16, body: &Value) -> bool {
    if !(200..300).contains(&http_status) {
        return false;
    }
    match body.get(ENVELOPE_CODE_FIELD) {
        None | Some(Value::Null) => true,
        Some(value) => value.as_i64() == Some(code::OK),
    }
}

/// 登录响应里的 `user.uuid` 与 `user.username`（有包络取 `data.user`，否则取顶层 `user`）。
pub fn login_user(body: &Value) -> (Option<String>, Option<String>) {
    let data = body
        .get(ENVELOPE_DATA_FIELD)
        .filter(|d| d.is_object())
        .unwrap_or(body);
    let user = data.get(LOGIN_USER_FIELD);
    let read = |field: &str| {
        user.and_then(|u| u.get(field))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    (read(LOGIN_USER_UUID_FIELD), read(LOGIN_USER_NAME_FIELD))
}
