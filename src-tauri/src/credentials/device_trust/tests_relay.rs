//! 转发段（prepare / settle）的单测：带不带头、写入 / 覆盖 / 删除 keyring、交给前端的 body 不含凭证。

use super::keys::token_key;
use super::relay::{prepare, settle, Prepared, FORBIDDEN_CLIENT_TYPE_FIELD};
use super::tests::{issued, ORIGIN, TOKEN_A, TOKEN_B, USER};
use super::types::{DeviceTrustOp, DeviceTrustOpRequest};
use super::vault::{header_value, remember, AccountRef};
use super::*;
use crate::security::ApiKeyStore;
use serde_json::{json, Value};

const BASE_URL: &str = "https://ub.example.test/api/v1";

fn request(op: DeviceTrustOp, payload: Value, user_uuid: Option<&str>) -> DeviceTrustOpRequest {
    DeviceTrustOpRequest {
        base_url: BASE_URL.to_string(),
        op,
        payload,
        token: Some("uat".to_string()),
        device_id: Some("device-1".to_string()),
        user_uuid: user_uuid.map(str::to_string),
    }
}

fn login_request() -> DeviceTrustOpRequest {
    let payload = json!({ "username": "Bob", "password": "secret", "refresh_ttl_days": 7 });
    request(DeviceTrustOp::Login, payload, None)
}

fn trust_header(prepared: &Prepared) -> Option<&str> {
    prepared
        .headers
        .iter()
        .find(|(name, _)| *name == DEVICE_TRUST_HEADER)
        .map(|(_, value)| value.as_str())
}

fn login_ok(token: Option<&str>) -> Value {
    let mut data = json!({
        "access_token": "uat",
        "refresh_token": "rt",
        "user": { "uuid": USER, "username": "Bob" }
    });
    if let Some(token) = token {
        data[RESPONSE_TOKEN_FIELD] = json!(token);
        data[RESPONSE_EXPIRES_FIELD] = json!("2027-01-12T00:00:00Z");
    }
    json!({ "code": 0, "message": "ok", "data": data })
}

#[test]
fn login_without_credential_sends_request_sentinel() {
    let vault = ApiKeyStore::in_memory();
    let prepared = prepare(&vault, login_request(), None).unwrap();
    assert_eq!(trust_header(&prepared), Some(DEVICE_TRUST_REQUEST_SENTINEL));
    assert_eq!(prepared.url, format!("{BASE_URL}/users"));
    assert_eq!(prepared.body["op"], "login");
}

#[test]
fn login_with_credential_sends_it() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["Bob"], issued(TOKEN_A));
    let prepared = prepare(&vault, login_request(), None).unwrap();
    assert_eq!(trust_header(&prepared), Some(TOKEN_A));
}

#[test]
fn change_password_carries_credential_of_current_account() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let change = |user: Option<&str>| {
        let payload = json!({ "old_password": "a", "password": "b" });
        request(DeviceTrustOp::ChangePassword, payload, user)
    };
    let explicit = prepare(&vault, change(Some(USER)), None).unwrap();
    assert_eq!(trust_header(&explicit), Some(TOKEN_A));
    let from_session = prepare(&vault, change(None), Some(USER.into())).unwrap();
    assert_eq!(trust_header(&from_session), Some(TOKEN_A));
    let unknown = prepare(&vault, change(None), None).unwrap();
    assert_eq!(trust_header(&unknown), Some(DEVICE_TRUST_REQUEST_SENTINEL));
}

#[test]
fn logout_never_carries_the_header() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    for payload in [json!({}), json!({ "refresh_token": "rt" })] {
        let req = request(DeviceTrustOp::Logout, payload, Some(USER));
        let prepared = prepare(&vault, req, None).unwrap();
        assert_eq!(trust_header(&prepared), None);
        assert!(prepared.headers.iter().all(|(_, value)| value != TOKEN_A));
    }
    assert!(DeviceTrustOp::Login.carries_trust());
    assert!(DeviceTrustOp::ChangePassword.carries_trust());
    assert!(!DeviceTrustOp::Logout.carries_trust());
}

#[test]
fn client_type_is_never_sent() {
    let vault = ApiKeyStore::in_memory();
    let mut req = login_request();
    req.payload[FORBIDDEN_CLIENT_TYPE_FIELD] = json!("desktop");
    let prepared = prepare(&vault, req, None).unwrap();
    assert!(prepared.body.get(FORBIDDEN_CLIENT_TYPE_FIELD).is_none());
}

#[test]
fn unparseable_base_url_is_a_route_error() {
    let vault = ApiKeyStore::in_memory();
    let mut req = login_request();
    req.base_url = String::new();
    assert!(prepare(&vault, req, None).is_err());
}

#[test]
fn login_success_stores_and_overwrites_credential() {
    let vault = ApiKeyStore::in_memory();
    let prepared = prepare(&vault, login_request(), None).unwrap();
    settle(&vault, &prepared, 200, Some(login_ok(Some(TOKEN_A))));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::LoginName("Bob"))),
        TOKEN_A
    );

    let prepared = prepare(&vault, login_request(), None).unwrap();
    assert_eq!(trust_header(&prepared), Some(TOKEN_A));
    settle(&vault, &prepared, 200, Some(login_ok(Some(TOKEN_B))));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        TOKEN_B
    );
}

#[test]
fn frontend_view_never_contains_the_credential() {
    let vault = ApiKeyStore::in_memory();
    let prepared = prepare(&vault, login_request(), None).unwrap();
    let view = settle(&vault, &prepared, 200, Some(login_ok(Some(TOKEN_A)))).unwrap();
    let text = view.to_string();
    assert!(!text.contains(TOKEN_A));
    assert!(!text.contains(RESPONSE_TOKEN_FIELD) && !text.contains(RESPONSE_EXPIRES_FIELD));
    assert_eq!(view["data"]["access_token"], "uat");
    assert_eq!(view["data"]["user"]["uuid"], USER);
}

#[test]
fn failed_login_stores_nothing_but_still_strips() {
    let vault = ApiKeyStore::in_memory();
    let prepared = prepare(&vault, login_request(), None).unwrap();
    let locked = json!({
        "code": 4222,
        "data": { "retry_after_seconds": 900, RESPONSE_TOKEN_FIELD: TOKEN_A }
    });
    let view = settle(&vault, &prepared, 429, Some(locked)).unwrap();
    assert!(!view.to_string().contains(TOKEN_A));
    assert_eq!(view["data"]["retry_after_seconds"], 900);
    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
}

#[test]
fn old_ub_without_credential_keeps_response_and_keyring_as_is() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let prepared = prepare(&vault, login_request(), None).unwrap();
    let original = login_ok(None);
    let view = settle(&vault, &prepared, 200, Some(original.clone())).unwrap();
    assert_eq!(view, original);
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        TOKEN_A
    );
    assert!(settle(&vault, &prepared, 502, None).is_none());
}

#[test]
fn change_password_response_with_new_credential_overwrites() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let payload = json!({ "old_password": "a", "password": "b" });
    let req = request(DeviceTrustOp::ChangePassword, payload, Some(USER));
    let prepared = prepare(&vault, req, None).unwrap();
    let ok = json!({
        "code": 0,
        "data": { "current_session_kept": true, RESPONSE_TOKEN_FIELD: TOKEN_B }
    });
    let view = settle(&vault, &prepared, 200, Some(ok)).unwrap();
    assert!(!view.to_string().contains(TOKEN_B));
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        TOKEN_B
    );
}

#[test]
fn logout_all_devices_removes_credential() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let req = request(DeviceTrustOp::Logout, json!({}), Some(USER));
    let prepared = prepare(&vault, req, None).unwrap();
    assert!(prepared.logout_all);
    settle(
        &vault,
        &prepared,
        200,
        Some(json!({ "code": 0, "data": null })),
    );
    assert!(!vault.has_raw_entry(&token_key(ORIGIN, USER)));
}

#[test]
fn single_device_logout_keeps_credential() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let payload = json!({ "refresh_token": "rt" });
    let req = request(DeviceTrustOp::Logout, payload, Some(USER));
    let prepared = prepare(&vault, req, None).unwrap();
    assert!(!prepared.logout_all);
    settle(
        &vault,
        &prepared,
        200,
        Some(json!({ "code": 0, "data": null })),
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        TOKEN_A
    );
}

/// Q-104：`.test` 保留域名永远不在服务器表里，转发直接按「后端不可达」拒绝，不发请求。
#[tokio::test]
async fn unregistered_origin_is_refused_before_any_request() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let response = relay(&vault, login_request(), None).await;
    assert_eq!(response.http_status, 0);
    assert!(response.body.is_none());
    assert_eq!(
        response.network_error.as_deref(),
        Some("backend route unavailable")
    );
}

#[test]
fn failed_logout_all_keeps_credential() {
    let vault = ApiKeyStore::in_memory();
    remember(&vault, ORIGIN, USER, &["bob"], issued(TOKEN_A));
    let req = request(DeviceTrustOp::Logout, json!({}), Some(USER));
    let prepared = prepare(&vault, req, None).unwrap();
    settle(
        &vault,
        &prepared,
        401,
        Some(json!({ "code": 401, "message": "expired" })),
    );
    assert_eq!(
        header_value(&vault, ORIGIN, Some(AccountRef::UserUuid(USER))),
        TOKEN_A
    );
}
