//! GitHub 设备码登录测试（本地模拟 OAuth 端点，内存令牌存储；轮询的「一秒」在测试下为 1 毫秒）。
//! 刷新测试见 `tests_refresh.rs`。

use std::time::Duration;

use serde_json::json;

use super::codes;
use super::oauth::{self, constants as oc, device, refresh};
use super::secret_slot::SlotSecret;
use super::tests::{fixture, Fixture};
use super::tests_mock::{json as reply, MockResponse, MockServer};
use super::types::{ForgeAccountOrigin, ForgePlatform};

/// 等后台轮询出结果的真实时间上限：按时间算，不按循环次数算（同样的次数在 Windows 定时器精度下
/// 是 30 秒，在 Linux 上只有两三秒）。成功用例的设备码有效期给足了（GENEROUS_EXPIRES_IN），不会先到期。
const WAIT_BUDGET: Duration = Duration::from_secs(60);

pub const ACCESS: &str = "ghu_DEVICEACCESS0123456789";
pub const REFRESH: &str = "ghr_DEVICEREFRESH0123456789";
/// 要走到成功的用例里设备码的有效期。测试下「一秒」是 1 毫秒，照平台常见的 900 只有
/// 0.9 秒，全量并跑时轮询任务被拖慢就会先过期；给足 10 分钟。
const GENEROUS_EXPIRES_IN: u64 = 600_000;

fn long_lived_code(interval: u64) -> Vec<MockResponse> {
    vec![device_code(interval, GENEROUS_EXPIRES_IN)]
}

pub fn device_code(interval: u64, expires_in: u64) -> MockResponse {
    reply(
        200,
        json!({
            "device_code": "dev-123", "user_code": "ABCD-1234",
            "verification_uri": "https://github.com/login/device",
            "expires_in": expires_in, "interval": interval
        }),
    )
}

pub fn pending(error: &str) -> MockResponse {
    reply(200, json!({ "error": error }))
}

/// 授权一直没完成（令牌端点始终答 authorization_pending）。
fn still_pending() -> Vec<MockResponse> {
    vec![pending("authorization_pending")]
}

pub fn granted(with_refresh: bool) -> MockResponse {
    let mut body =
        json!({ "access_token": ACCESS, "token_type": "bearer", "scope": "repo,read:org" });
    if with_refresh {
        body["refresh_token"] = json!(REFRESH);
        body["expires_in"] = json!(28800);
        body["refresh_token_expires_in"] = json!(15897600);
    }
    reply(200, body)
}

pub fn user_ok() -> MockResponse {
    reply(200, json!({"login": "alice"})).header("x-oauth-scopes", "repo, read:org")
}

/// 每个测试独立的用户作用域（设备码登录按作用域只保留一个）。
pub async fn setup() -> (MockServer, Fixture) {
    let server = MockServer::start().await;
    let mut fx = fixture(&server);
    fx.store.oauth_base_override = Some(server.base.clone());
    fx.store.user_scope = uuid::Uuid::new_v4().to_string();
    (server, fx)
}

/// 反复查询直到结束（测试里轮询很快，给足余量）。平台 API 是本机明文 http 的 mock，
/// 走测试入口放行；生产入口 `oauth::poll` 对明文 http 的拒绝见 `tests_oauth_http.rs`。
async fn poll_until_done(
    fx: &Fixture,
    flow_id: &str,
) -> super::types::ForgeResult<(super::types::ForgeAccountInfo, SlotSecret)> {
    let give_up = tokio::time::Instant::now() + WAIT_BUDGET;
    while tokio::time::Instant::now() < give_up {
        if let Some(done) = oauth::poll_allowing_mock_http(&fx.store, flow_id).await? {
            return Ok(done);
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    panic!("设备码登录没有结束");
}

pub fn form_field(raw: &str, name: &str) -> Option<String> {
    url::form_urlencoded::parse(raw.as_bytes())
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.into_owned())
}

#[tokio::test]
async fn device_flow_success_after_pending_saves_envelope() {
    let (server, fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, long_lived_code(5));
    server.on(
        "POST",
        oc::TOKEN_PATH,
        vec![
            pending("authorization_pending"),
            pending("authorization_pending"),
            granted(true),
        ],
    );
    server.on("GET", "/user", vec![user_ok()]);
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .unwrap();
    assert_eq!(started.user_code.as_deref(), Some("ABCD-1234"));
    assert_eq!(started.verification_url, "https://github.com/login/device");
    assert_eq!(
        (started.interval, u64::from(started.expires_in)),
        (5, GENEROUS_EXPIRES_IN)
    );
    let (account, slot) = poll_until_done(&fx, &started.flow_id).await.unwrap();
    assert_eq!(account.origin, ForgeAccountOrigin::DeviceFlow);
    assert_eq!(account.key, "github/github.com/alice");
    assert!(account.missing_scopes.is_empty());
    let SlotSecret::OAuth(secret) = &slot else {
        panic!("带 refresh_token 时应写信封");
    };
    assert_eq!(secret.refresh_token, REFRESH);
    assert_eq!(secret.client_id, oc::GITHUB_DEVICE_CLIENT_ID);
    assert!(secret.expires_at > refresh::now_secs() + 28000);
    fx.store.save_secret(account.clone(), &slot).unwrap();
    assert_eq!(fx.store.token(&account.key).unwrap(), ACCESS);
    assert_eq!(server.hits_to("POST", oc::TOKEN_PATH).len(), 3);
    // 请求体：只带 client_id 与权限 / 设备码，不带 client_secret。
    let code_req = &server.hits_to("POST", oc::DEVICE_CODE_PATH)[0];
    assert_eq!(
        form_field(&code_req.raw, "client_id").as_deref(),
        Some(oc::GITHUB_DEVICE_CLIENT_ID)
    );
    assert_eq!(
        form_field(&code_req.raw, "scope").as_deref(),
        Some("repo read:org")
    );
    assert_eq!(code_req.headers.get("accept").unwrap(), "application/json");
    for hit in server.hits_to("POST", oc::TOKEN_PATH) {
        assert!(form_field(&hit.raw, "client_secret").is_none());
        assert_eq!(
            form_field(&hit.raw, "device_code").as_deref(),
            Some("dev-123")
        );
        assert_eq!(
            form_field(&hit.raw, "grant_type").as_deref(),
            Some(oc::GRANT_DEVICE_CODE)
        );
    }
    // 结果取走后这次登录就结束了。
    let err = oauth::poll(&fx.store, &started.flow_id).await.unwrap_err();
    assert_eq!(err.code, codes::OAUTH_FLOW_NOT_FOUND);
    let text = format!("{slot:?} {}", serde_json::to_string(&account).unwrap());
    assert!(!text.contains(ACCESS) && !text.contains(REFRESH));
}

#[tokio::test]
async fn device_flow_without_refresh_token_is_plain() {
    let (server, fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, long_lived_code(5));
    server.on("POST", oc::TOKEN_PATH, vec![granted(false)]);
    server.on("GET", "/user", vec![user_ok()]);
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .unwrap();
    let (_, slot) = poll_until_done(&fx, &started.flow_id).await.unwrap();
    assert_eq!(slot, SlotSecret::Plain(ACCESS.into()));
}

#[tokio::test]
async fn slow_down_adds_five_seconds_and_keeps_it() {
    let (server, fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, long_lived_code(1));
    server.on(
        "POST",
        oc::TOKEN_PATH,
        vec![pending("slow_down"), pending("slow_down"), granted(false)],
    );
    server.on("GET", "/user", vec![user_ok()]);
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .unwrap();
    assert_eq!(started.interval, 5, "间隔不低于 5 秒");
    let give_up = tokio::time::Instant::now() + WAIT_BUDGET;
    while tokio::time::Instant::now() < give_up {
        if device::interval_of(&started.flow_id) == Some(15) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    assert_eq!(device::interval_of(&started.flow_id), Some(15));
    poll_until_done(&fx, &started.flow_id).await.unwrap();
}

#[tokio::test]
async fn device_flow_terminal_errors_map_to_codes() {
    for (error, code) in [
        ("expired_token", codes::OAUTH_EXPIRED),
        ("access_denied", codes::OAUTH_DENIED),
        ("device_flow_disabled", codes::NOT_SUPPORTED),
    ] {
        let (server, fx) = setup().await;
        server.on("POST", oc::DEVICE_CODE_PATH, long_lived_code(5));
        server.on("POST", oc::TOKEN_PATH, vec![pending(error)]);
        let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
            .await
            .unwrap();
        let err = poll_until_done(&fx, &started.flow_id).await.unwrap_err();
        assert_eq!(err.code, code, "{error}");
        assert!(server.hits_to("GET", "/user").is_empty());
    }
}

#[tokio::test]
async fn device_code_expiry_is_enforced_locally() {
    let (server, fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, vec![device_code(5, 12)]);
    server.on("POST", oc::TOKEN_PATH, still_pending());
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .unwrap();
    let err = poll_until_done(&fx, &started.flow_id).await.unwrap_err();
    assert_eq!(err.code, codes::OAUTH_EXPIRED);
}

#[tokio::test]
async fn cancel_stops_polling_and_other_scope_cannot_take() {
    let (server, mut fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, vec![device_code(5, 900)]);
    server.on("POST", oc::TOKEN_PATH, still_pending());
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .unwrap();
    let own_scope = fx.store.user_scope.clone();
    fx.store.user_scope = "someone-else".into();
    assert_eq!(
        oauth::poll(&fx.store, &started.flow_id)
            .await
            .unwrap_err()
            .code,
        codes::OAUTH_FLOW_NOT_FOUND
    );
    fx.store.user_scope = own_scope;
    tokio::time::sleep(Duration::from_millis(20)).await;
    oauth::cancel(&fx.store, &started.flow_id);
    tokio::time::sleep(Duration::from_millis(5)).await;
    let after_cancel = server.hits_to("POST", oc::TOKEN_PATH).len();
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(
        server.hits_to("POST", oc::TOKEN_PATH).len(),
        after_cancel,
        "取消后不再轮询"
    );
    assert_eq!(
        oauth::poll(&fx.store, &started.flow_id)
            .await
            .unwrap_err()
            .code,
        codes::OAUTH_FLOW_NOT_FOUND
    );
    oauth::cancel(&fx.store, &started.flow_id);
}

#[tokio::test]
async fn gitlab_and_enterprise_hosts_are_not_supported() {
    let (server, fx) = setup().await;
    for (platform, host) in [
        (ForgePlatform::Gitlab, "gitlab.com"),
        (ForgePlatform::Github, "ghe.corp"),
        (ForgePlatform::Gitee, "gitee.com"),
    ] {
        let err = oauth::start(&fx.store, platform, host).await.unwrap_err();
        assert_eq!(err.code, codes::NOT_SUPPORTED);
    }
    assert!(server.hits().is_empty(), "不支持时不发请求");
}

/// 替换原 `tests.rs` 的 `oauth_is_not_supported_yet`：github.com 现已进入设备码流程，其余平台仍不支持。
#[tokio::test]
async fn oauth_device_flow_is_supported_for_github() {
    let (server, fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, vec![device_code(5, 900)]);
    server.on("POST", oc::TOKEN_PATH, still_pending());
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .expect("github.com 应进入设备码流程，不再返回 NOT_SUPPORTED");
    assert_eq!(started.user_code.as_deref(), Some("ABCD-1234"));
    assert_eq!(server.hits_to("POST", oc::DEVICE_CODE_PATH).len(), 1);
    oauth::cancel(&fx.store, &started.flow_id);
    let err = oauth::start(&fx.store, ForgePlatform::Gitlab, "gitlab.com")
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::NOT_SUPPORTED);
    assert_eq!(server.hits_to("POST", oc::DEVICE_CODE_PATH).len(), 1);
}
