//! A4：第三方 Skill 下载取账号令牌时，设备码登录的令牌快过期要先刷新，带新令牌去下载。
//! 从 `thirdparty_github_tests.rs` 拆出，账号、下载等辅助函数沿用那边的。

use super::*;
use crate::forge::oauth::constants::TOKEN_PATH;
use crate::forge::oauth::refresh::now_secs;
use crate::forge::secret_slot::{OAuthSecret, SlotSecret, OAUTH_SLOT_KIND};
use crate::forge::types::ForgeAccountOrigin;

const REFRESHED_TOKEN: &str = "forge-account-token-refreshed";
/// 离过期只剩这么多秒：在刷新提前量之内，取令牌前必须先刷新。
const NEARLY_EXPIRED_SECS: i64 = 10;
const REFRESHED_EXPIRES_IN_SECS: i64 = 28_800;

/// 设备码登录的账号，令牌快过期；OAuth 端点指向本机 mock 服务。
fn store_with_expiring_device_account(dir: &Path, server: &MockServer) -> AccountStore {
    let mut store = empty_store(dir);
    store.oauth_base_override = Some(server.base.clone());
    let account = ForgeAccountInfo {
        origin: ForgeAccountOrigin::DeviceFlow,
        ..account()
    };
    let secret = SlotSecret::OAuth(OAuthSecret {
        kind: OAUTH_SLOT_KIND.into(),
        access_token: ACCOUNT_TOKEN.into(),
        refresh_token: "refresh-old".into(),
        expires_at: now_secs() + NEARLY_EXPIRED_SECS,
        refresh_expires_at: None,
        client_id: "cid".into(),
    });
    store.save_secret(account, &secret).unwrap();
    store
}

#[tokio::test]
async fn expiring_device_flow_token_is_refreshed_before_download() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on(
        "POST",
        TOKEN_PATH,
        vec![json(
            200,
            serde_json::json!({
                "access_token": REFRESHED_TOKEN,
                "refresh_token": "refresh-new",
                "expires_in": REFRESHED_EXPIRES_IN_SECS,
            }),
        )],
    );
    server.on("GET", API_PATH, vec![json(200, serde_json::json!("zip"))]);
    let store = store_with_expiring_device_account(dir.path(), &server);
    download(&server, &store).await.unwrap();
    assert_eq!(server.hits_to("POST", TOKEN_PATH).len(), 1);
    let sent: Vec<String> = server
        .hits_to("GET", API_PATH)
        .iter()
        .filter_map(|h| h.headers.get("authorization"))
        .map(|v| v.to_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(sent, vec![format!("Bearer {REFRESHED_TOKEN}")]);
}
