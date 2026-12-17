//! forge 账号、客户端错误分类与安全约束测试（本地模拟平台，内存令牌存储）。

use std::sync::Arc;

use serde_json::json;

use super::accounts::{add_account, normalize_host, AccountAddInput};
use super::client::{mask_token, AuthStyle, ForgeClient};
use super::codes;
use super::store::{AccountStore, MemorySecretStore};
use super::tests_mock::{json as reply, MockServer};
use super::types::{ForgeAccountInfo, ForgePlatform};

pub const TOKEN: &str = "ghp_SUPERSECRETTOKEN0123456789";

pub struct Fixture {
    pub _dir: tempfile::TempDir,
    pub secrets: Arc<MemorySecretStore>,
    pub store: AccountStore,
}

pub fn fixture(server: &MockServer) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let mut store = AccountStore::new(dir.path(), "user-hash".into(), secrets.clone());
    store.api_base_override = Some(server.base.clone());
    Fixture {
        _dir: dir,
        secrets,
        store,
    }
}

pub fn add_input(platform: ForgePlatform, host: &str) -> AccountAddInput<'_> {
    AccountAddInput {
        platform,
        host,
        token: TOKEN,
        allow_insecure_http: true,
    }
}

/// 直接登记一个账号（不走校验），供平台接口测试使用。
pub fn seed(fx: &Fixture, platform: ForgePlatform, host: &str, login: &str) -> ForgeAccountInfo {
    let account = ForgeAccountInfo {
        key: super::accounts::account_key(platform, host, login),
        platform,
        host: host.into(),
        login: login.into(),
        scopes: None,
        missing_scopes: Vec::new(),
        allow_insecure_http: true,
        token_mask: mask_token(TOKEN),
        added_at: "2026-01-01T00:00:00Z".into(),
        origin: Default::default(),
        reauth_required: false,
        cli_check_issue: None,
    };
    fx.store.save(account.clone(), TOKEN).unwrap();
    account
}

pub fn assert_no_token(text: &str) {
    assert!(!text.contains(TOKEN), "令牌泄露: {text}");
}

#[tokio::test]
async fn github_add_reads_scopes_and_lists_missing() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/user",
        vec![reply(200, json!({"login": "alice"})).header("x-oauth-scopes", "repo, gist")],
    );
    let fx = fixture(&server);
    let account = add_account(&fx.store, add_input(ForgePlatform::Github, "github.com"))
        .await
        .unwrap();
    assert_eq!(account.key, "github/github.com/alice");
    assert_eq!(account.scopes, Some(vec!["repo".into(), "gist".into()]));
    assert_eq!(account.missing_scopes, vec!["read:org".to_string()]);
    assert_eq!(account.token_mask, "ghp_****");
    assert_no_token(&serde_json::to_string(&account).unwrap());
    assert_no_token(&std::fs::read_to_string(&fx.store.index_path).unwrap());
    assert_eq!(fx.store.token(&account.key).unwrap(), TOKEN);
    let auth = server.hits()[0].headers["authorization"]
        .to_str()
        .unwrap()
        .to_string();
    assert_eq!(auth, format!("Bearer {TOKEN}"));
}

#[tokio::test]
async fn github_fine_grained_token_has_unknown_scopes() {
    let server = MockServer::start().await;
    server.on("GET", "/user", vec![reply(200, json!({"login": "alice"}))]);
    let fx = fixture(&server);
    let account = add_account(&fx.store, add_input(ForgePlatform::Github, "github.com"))
        .await
        .unwrap();
    assert_eq!(account.scopes, None);
    assert!(account.missing_scopes.is_empty());
}

#[tokio::test]
async fn gitlab_add_uses_token_self_scopes() {
    let server = MockServer::start().await;
    server
        .on("GET", "/user", vec![reply(200, json!({"username": "bob"}))])
        .on(
            "GET",
            "/personal_access_tokens/self",
            vec![reply(200, json!({"scopes": ["read_api"]}))],
        );
    let fx = fixture(&server);
    let account = add_account(&fx.store, add_input(ForgePlatform::Gitlab, "git.corp.com"))
        .await
        .unwrap();
    assert_eq!(account.scopes, Some(vec!["read_api".into()]));
    assert_eq!(account.missing_scopes, vec!["api".to_string()]);
    let hit = &server.hits()[0];
    assert_eq!(hit.headers["private-token"].to_str().unwrap(), TOKEN);
}

#[tokio::test]
async fn gitee_add_passes_token_as_query_and_scopes_unknown() {
    let server = MockServer::start().await;
    server.on("GET", "/user", vec![reply(200, json!({"login": "carol"}))]);
    let fx = fixture(&server);
    let account = add_account(&fx.store, add_input(ForgePlatform::Gitee, "gitee.com"))
        .await
        .unwrap();
    assert_eq!(account.scopes, None);
    assert!(server.hits()[0].query.contains("access_token="));
}

#[tokio::test]
async fn invalid_token_401_is_token_invalid_and_nothing_stored() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/user",
        vec![reply(
            401,
            json!({"message": format!("Bad credentials {TOKEN}")}),
        )],
    );
    let fx = fixture(&server);
    let err = add_account(&fx.store, add_input(ForgePlatform::Github, "github.com"))
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::TOKEN_INVALID);
    assert_no_token(&err.message);
    assert_eq!(fx.secrets.len(), 0);
    assert!(fx.store.list().unwrap().is_empty());
}

fn github_client(server: &MockServer) -> ForgeClient {
    ForgeClient::new(&server.base, AuthStyle::Bearer, TOKEN.into(), true).unwrap()
}

#[tokio::test]
async fn forbidden_without_rate_headers_is_scope_missing() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/x",
        vec![reply(403, json!({"message": "Resource not accessible"}))],
    );
    let err = github_client(&server)
        .get("/x", "/x", &[])
        .await
        .unwrap()
        .ok()
        .unwrap_err();
    assert_eq!(err.code, codes::SCOPE_MISSING);
    assert!(!err.retryable);
}

#[tokio::test]
async fn rate_limited_429_retries_then_reports_retryable() {
    let server = MockServer::start().await;
    server.on("GET", "/x", vec![reply(429, json!({}))]);
    let err = github_client(&server)
        .get("/x", "/x", &[])
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::RATE_LIMITED);
    assert!(err.retryable);
    let attempts = server.hits_to("GET", "/x").len() as u32;
    assert_eq!(attempts, super::constants::MAX_RETRIES + 1);
}

#[tokio::test]
async fn forbidden_with_exhausted_quota_is_rate_limited_and_recovers() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/x",
        vec![
            reply(403, json!({"message": "API rate limit exceeded"}))
                .header("x-ratelimit-remaining", "0"),
            reply(200, json!({"ok": true})),
        ],
    );
    let resp = github_client(&server).get("/x", "/x", &[]).await.unwrap();
    assert_eq!(resp.status, 200);
    server.on(
        "GET",
        "/y",
        vec![reply(403, json!({})).header("x-ratelimit-remaining", "0")],
    );
    let err = github_client(&server)
        .get("/y", "/y", &[])
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::RATE_LIMITED);
}

#[tokio::test]
async fn long_retry_after_gives_up_immediately() {
    let server = MockServer::start().await;
    server.on(
        "GET",
        "/x",
        vec![reply(429, json!({})).header("retry-after", "3600")],
    );
    let err = github_client(&server)
        .get("/x", "/x", &[])
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::RATE_LIMITED);
    assert_eq!(server.hits_to("GET", "/x").len(), 1);
}

#[tokio::test]
async fn network_failure_is_retryable_network_error() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let client = ForgeClient::new(&base, AuthStyle::Bearer, TOKEN.into(), true).unwrap();
    let err = client.get("/x", "/x", &[]).await.unwrap_err();
    assert_eq!(err.code, codes::NETWORK);
    assert!(err.retryable);
    assert_no_token(&err.message);
    assert_no_token(&format!("{client:?}"));
}

#[tokio::test]
async fn unconfirmed_http_host_is_rejected() {
    let err = normalize_host("http://git.corp.local", false).unwrap_err();
    assert_eq!(err.code, codes::INSECURE_HOST);
    let err = ForgeClient::new(
        "http://git.corp.local/api/v4",
        AuthStyle::PrivateToken,
        TOKEN.into(),
        false,
    )
    .unwrap_err();
    assert_eq!(err.code, codes::INSECURE_HOST);
    assert!(normalize_host("ftp://x", false).is_err());
    let server = MockServer::start().await;
    let fx = fixture(&server);
    let mut input = add_input(ForgePlatform::Gitlab, "http://git.corp.local");
    input.allow_insecure_http = false;
    let err = add_account(&fx.store, input).await.unwrap_err();
    assert_eq!(err.code, codes::INSECURE_HOST);
    assert!(server.hits().is_empty(), "未确认的 http 主机不得发出请求");
}

#[test]
fn normalize_host_variants() {
    assert_eq!(normalize_host("GitHub.com", false).unwrap(), "github.com");
    assert_eq!(
        normalize_host("https://git.corp:8443/", false).unwrap(),
        "git.corp:8443"
    );
    assert_eq!(normalize_host("http://git.corp", true).unwrap(), "git.corp");
    assert_eq!(
        normalize_host("https://u:p@git.corp", false)
            .unwrap_err()
            .code,
        codes::INVALID_INPUT
    );
    assert_eq!(
        normalize_host("git.corp/group", false).unwrap_err().code,
        codes::INVALID_INPUT
    );
    assert_eq!(
        normalize_host("", false).unwrap_err().code,
        codes::INVALID_INPUT
    );
}

#[test]
fn api_base_follows_platform_and_host() {
    use super::api::api_base;
    assert_eq!(
        api_base(ForgePlatform::Github, "github.com", false),
        "https://api.github.com"
    );
    assert_eq!(
        api_base(ForgePlatform::Github, "ghe.corp", false),
        "https://ghe.corp/api/v3"
    );
    assert_eq!(
        api_base(ForgePlatform::Gitlab, "gitlab.com", false),
        "https://gitlab.com/api/v4"
    );
    assert_eq!(
        api_base(ForgePlatform::Gitlab, "git.corp:8080", true),
        "http://git.corp:8080/api/v4"
    );
    assert_eq!(
        api_base(ForgePlatform::Gitee, "gitee.com", false),
        "https://gitee.com/api/v5"
    );
}

#[tokio::test]
async fn remove_deletes_keyring_entry_and_index() {
    let server = MockServer::start().await;
    let fx = fixture(&server);
    let account = seed(&fx, ForgePlatform::Github, "github.com", "alice");
    assert_eq!(fx.secrets.len(), 1);
    let rest = fx.store.remove(&account.key).unwrap();
    assert!(rest.is_empty());
    assert_eq!(fx.secrets.len(), 0);
    assert_eq!(
        fx.store.token(&account.key).unwrap_err().code,
        codes::ACCOUNT_REQUIRED
    );
    assert!(
        fx.store.remove(&account.key).unwrap().is_empty(),
        "重复删除应幂等"
    );
}

// 原 oauth_is_not_supported_yet 已改为正向断言，见 tests_oauth.rs::oauth_device_flow_is_supported_for_github。

#[test]
fn token_mask_hides_short_tokens() {
    assert_eq!(mask_token("abc"), "****");
    assert_eq!(mask_token("glpat-abcdefgh"), "glpa****");
}
