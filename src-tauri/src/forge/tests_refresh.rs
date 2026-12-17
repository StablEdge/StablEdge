//! 设备码令牌的刷新测试（本地模拟 OAuth 端点与平台 API，内存令牌存储）。

use serde_json::json;

use super::codes;
use super::oauth::{constants as oc, refresh};
use super::secret_slot::SlotSecret;
use super::tests::{assert_no_token, seed, Fixture, TOKEN};
use super::tests_mock::json as reply;
use super::tests_oauth::user_ok;
use super::tests_oauth::{form_field, pending, setup, ACCESS, REFRESH};
use super::tests_onboard::oauth_secret;
use super::types::{ForgeAccountInfo, ForgeAccountOrigin, ForgePlatform};

fn seed_device(fx: &Fixture, expires_at: i64) -> ForgeAccountInfo {
    let mut account = seed(fx, ForgePlatform::Github, "github.com", "alice");
    account.origin = ForgeAccountOrigin::DeviceFlow;
    fx.store
        .save_secret(account.clone(), &oauth_secret(ACCESS, REFRESH, expires_at))
        .unwrap();
    account
}

fn new_grant() -> super::tests_mock::MockResponse {
    reply(
        200,
        json!({"access_token": "ghu_NEW", "refresh_token": "ghr_NEW", "expires_in": 28800}),
    )
}

#[tokio::test]
async fn refresh_near_expiry_replaces_slot_atomically() {
    let (server, fx) = setup().await;
    server.on("POST", oc::TOKEN_PATH, vec![new_grant()]);
    let account = seed_device(&fx, refresh::now_secs() + 10);
    let (token, refreshed) = refresh::fresh_token(&fx.store, &account.key, false)
        .await
        .unwrap();
    assert_eq!((token.as_str(), refreshed), ("ghu_NEW", true));
    let SlotSecret::OAuth(secret) = fx.store.secret(&account.key).unwrap() else {
        panic!("刷新后仍是信封");
    };
    assert_eq!(secret.refresh_token, "ghr_NEW");
    assert_eq!(secret.client_id, "cid", "沿用签发时的 client_id");
    let hit = &server.hits_to("POST", oc::TOKEN_PATH)[0];
    assert_eq!(
        form_field(&hit.raw, "grant_type").as_deref(),
        Some("refresh_token")
    );
    assert_eq!(
        form_field(&hit.raw, "refresh_token").as_deref(),
        Some(REFRESH)
    );
    assert_eq!(form_field(&hit.raw, "client_id").as_deref(), Some("cid"));
    assert!(form_field(&hit.raw, "client_secret").is_none());
    // 未到期：不刷新。
    let fresh = seed_device(&fx, refresh::now_secs() + 3600);
    let (token, refreshed) = refresh::fresh_token(&fx.store, &fresh.key, false)
        .await
        .unwrap();
    assert_eq!((token.as_str(), refreshed), (ACCESS, false));
    assert_eq!(server.hits_to("POST", oc::TOKEN_PATH).len(), 1);
}

#[tokio::test]
async fn refresh_failure_marks_reauth_required() {
    let (server, fx) = setup().await;
    server.on("POST", oc::TOKEN_PATH, vec![pending("bad_refresh_token")]);
    let account = seed_device(&fx, refresh::now_secs() - 1);
    let err = refresh::fresh_token(&fx.store, &account.key, false)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::REAUTH_REQUIRED);
    assert_no_token(&err.message);
    assert!(!err.message.contains(REFRESH));
    assert!(fx.store.find(&account.key).unwrap().reauth_required);
    assert_eq!(fx.secrets.len(), 0, "失效的令牌组已删除");
}

#[tokio::test]
async fn refresh_network_error_keeps_slot() {
    let (_server, mut fx) = setup().await;
    // 指向一个没有监听的端口：网络错误，可重试，不动存储。
    fx.store.oauth_base_override = Some("http://127.0.0.1:9".into());
    let account = seed_device(&fx, refresh::now_secs() - 1);
    let err = refresh::fresh_token(&fx.store, &account.key, false)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::NETWORK);
    assert!(err.retryable);
    assert!(!fx.store.find(&account.key).unwrap().reauth_required);
    assert_eq!(fx.store.token(&account.key).unwrap(), ACCESS);
}

#[tokio::test]
async fn plain_slots_are_never_refreshed() {
    let (server, fx) = setup().await;
    let account = seed(&fx, ForgePlatform::Github, "github.com", "alice");
    let (token, refreshed) = refresh::fresh_token(&fx.store, &account.key, true)
        .await
        .unwrap();
    assert_eq!((token.as_str(), refreshed), (TOKEN, false));
    assert!(server.hits().is_empty());
}

// 401 后刷新重试（`call_with_refresh`）由平台联动用：图形版命令与终端桥共用，两种宿主都编。
#[tokio::test]
async fn unauthorized_call_refreshes_once_and_retries() {
    let (server, fx) = setup().await;
    server.on("POST", oc::TOKEN_PATH, vec![new_grant()]);
    server.on(
        "GET",
        "/user",
        vec![reply(401, json!({"message": "Bad credentials"})), user_ok()],
    );
    let account = seed_device(&fx, refresh::now_secs() + 3600);
    let login = refresh::call_with_refresh(&fx.store, &account, |api| async move {
        api.current_user().await.map(|u| u.login)
    })
    .await
    .unwrap();
    assert_eq!(login, "alice");
    let users = server.hits_to("GET", "/user");
    assert_eq!(users.len(), 2);
    assert_eq!(
        users[1].headers.get("authorization").unwrap(),
        "Bearer ghu_NEW"
    );
    assert_eq!(server.hits_to("POST", oc::TOKEN_PATH).len(), 1);
}

#[tokio::test]
async fn unauthorized_plain_token_is_not_retried() {
    let (server, fx) = setup().await;
    server.on(
        "GET",
        "/user",
        vec![reply(401, json!({"message": "Bad credentials"}))],
    );
    let account = seed(&fx, ForgePlatform::Github, "github.com", "alice");
    let err = refresh::call_with_refresh(&fx.store, &account, |api| async move {
        api.current_user().await.map(|u| u.login)
    })
    .await
    .unwrap_err();
    assert_eq!(err.code, codes::TOKEN_INVALID);
    assert_eq!(server.hits_to("GET", "/user").len(), 1);
    assert!(server.hits_to("POST", oc::TOKEN_PATH).is_empty());
}

// 同步取凭据的入口（任务同步、接单、第三方下载）联网前都先调 `refresh_due`。
#[tokio::test]
async fn refresh_due_refreshes_only_expiring_device_flow_accounts() {
    let (server, fx) = setup().await;
    server.on("POST", oc::TOKEN_PATH, vec![new_grant()]);
    let device = seed_device(&fx, refresh::now_secs() + 10);
    let plain = seed(&fx, ForgePlatform::Gitlab, "gitlab.com", "bob");
    refresh::refresh_due(&fx.store).await;
    assert_eq!(fx.store.token(&device.key).unwrap(), "ghu_NEW");
    assert_eq!(fx.store.token(&plain.key).unwrap(), TOKEN);
    assert_eq!(server.hits_to("POST", oc::TOKEN_PATH).len(), 1);
    // 刚刷新过、离过期还远：再调一次不联网。
    refresh::refresh_due(&fx.store).await;
    assert_eq!(server.hits_to("POST", oc::TOKEN_PATH).len(), 1);
}

#[tokio::test]
async fn refresh_due_swallows_failures_and_skips_accounts_needing_reauth() {
    let (server, fx) = setup().await;
    server.on("POST", oc::TOKEN_PATH, vec![pending("bad_refresh_token")]);
    let account = seed_device(&fx, refresh::now_secs() - 1);
    // 刷新被拒：不向调用方报错，只把账号标成需要重新登录。
    refresh::refresh_due(&fx.store).await;
    assert!(fx.store.find(&account.key).unwrap().reauth_required);
    // 已标记的账号不再去刷新。
    refresh::refresh_due(&fx.store).await;
    assert_eq!(server.hits_to("POST", oc::TOKEN_PATH).len(), 1);
}
