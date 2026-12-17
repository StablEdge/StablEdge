//! 设备码登录的生产入口 `oauth::poll` 不放行明文 http（`tests_oauth.rs` 的成功用例走测试入口
//! `poll_allowing_mock_http`，因为本机 mock 只能是 http）。

use std::time::Duration;

use super::codes;
use super::oauth::{self, constants as oc};
use super::tests_oauth::{device_code, granted, setup, user_ok};
use super::types::ForgePlatform;

/// 令牌拿到后校验身份时，指向 http 的 API 基址被拒绝（FORGE_INSECURE_HOST），不发 /user 请求。
#[tokio::test]
async fn production_poll_rejects_plain_http_api() {
    let (server, fx) = setup().await;
    server.on("POST", oc::DEVICE_CODE_PATH, vec![device_code(5, 900)]);
    server.on("POST", oc::TOKEN_PATH, vec![granted(false)]);
    server.on("GET", "/user", vec![user_ok()]);
    let started = oauth::start(&fx.store, ForgePlatform::Github, "github.com")
        .await
        .unwrap();
    let mut result = None;
    for _ in 0..2000 {
        match oauth::poll(&fx.store, &started.flow_id).await {
            Ok(None) => tokio::time::sleep(Duration::from_millis(2)).await,
            other => {
                result = Some(other);
                break;
            }
        }
    }
    let err = result.expect("设备码登录没有结束").unwrap_err();
    assert_eq!(err.code, codes::INSECURE_HOST);
    assert!(
        server.hits_to("GET", "/user").is_empty(),
        "明文 http 不得发出身份请求"
    );
}
