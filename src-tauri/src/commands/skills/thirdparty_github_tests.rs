//! Q334：第三方 Skill 下载只用代码托管里的 github.com 账号，不读环境变量、不调 gh。

use super::*;
use crate::forge::accounts::account_key;
use crate::forge::client::mask_token;
use crate::forge::constants::GITHUB_PUBLIC_HOST;
use crate::forge::store::MemorySecretStore;
use crate::forge::tests_mock::{json, MockServer};
use crate::forge::types::{ForgeAccountInfo, ForgePlatform};
use std::path::Path;
use std::sync::Arc;

#[path = "thirdparty_github_refresh_tests.rs"]
mod refresh;

const OWNER: &str = "acme";
const REPO: &str = "skills";
const LOGIN: &str = "octo";
const ACCOUNT_TOKEN: &str = "forge-account-token";
const ENV_TOKEN: &str = "env-token-must-not-be-used";
const ARCHIVE_PATH: &str = "/acme/skills/archive/HEAD.zip";
const API_PATH: &str = "/repos/acme/skills/zipball";

fn empty_store(dir: &Path) -> AccountStore {
    AccountStore::new(dir, "user".into(), Arc::new(MemorySecretStore::default()))
}

fn account() -> ForgeAccountInfo {
    ForgeAccountInfo {
        key: account_key(ForgePlatform::Github, GITHUB_PUBLIC_HOST, LOGIN),
        platform: ForgePlatform::Github,
        host: GITHUB_PUBLIC_HOST.into(),
        login: LOGIN.into(),
        scopes: None,
        missing_scopes: Vec::new(),
        allow_insecure_http: false,
        token_mask: mask_token(ACCOUNT_TOKEN),
        added_at: "2026-11-07T00:00:00Z".into(),
        origin: Default::default(),
        reauth_required: false,
        cli_check_issue: None,
    }
}

fn store_with_account(dir: &Path) -> AccountStore {
    let store = empty_store(dir);
    store.save(account(), ACCOUNT_TOKEN).unwrap();
    store
}

fn endpoints(server: &MockServer) -> GithubEndpoints<'_> {
    GithubEndpoints {
        web: &server.base,
        api: &server.base,
    }
}

fn auth_headers(server: &MockServer) -> Vec<String> {
    server
        .hits()
        .iter()
        .filter_map(|h| h.headers.get("authorization"))
        .map(|v| v.to_str().unwrap_or_default().to_string())
        .collect()
}

/// Q-81：下载流式落到临时文件，成功时读回文件内容。
async fn download_limited(
    server: &MockServer,
    store: &AccountStore,
    max_archive_bytes: u64,
) -> (tempfile::TempDir, Result<Vec<u8>, SerializableError>) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("archive.zip");
    let client = reqwest::Client::new();
    let result = download_with_account(
        store,
        &client,
        &endpoints(server),
        OWNER,
        REPO,
        &path,
        max_archive_bytes,
    )
    .await
    .map(|()| std::fs::read(&path).unwrap());
    (dir, result)
}

async fn download(server: &MockServer, store: &AccountStore) -> Result<Vec<u8>, SerializableError> {
    let max = crate::security::skill_install::StagingLimits::THIRDPARTY_REPO.max_archive_bytes;
    download_limited(server, store, max).await.1
}

#[tokio::test]
async fn account_present_sends_bearer_to_api() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", API_PATH, vec![json(200, serde_json::json!("zip"))]);
    let bytes = download(&server, &store_with_account(dir.path()))
        .await
        .unwrap();
    assert_eq!(bytes, b"\"zip\"");
    assert_eq!(server.hits_to("GET", API_PATH).len(), 1);
    assert_eq!(
        auth_headers(&server),
        vec![format!("Bearer {ACCOUNT_TOKEN}")]
    );
}

#[tokio::test]
async fn no_account_downloads_anonymously() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on(
        "GET",
        ARCHIVE_PATH,
        vec![json(200, serde_json::json!("zip"))],
    );
    download(&server, &empty_store(dir.path())).await.unwrap();
    assert_eq!(server.hits_to("GET", ARCHIVE_PATH).len(), 1);
    assert!(auth_headers(&server).is_empty());
}

#[tokio::test]
async fn gh_token_env_is_never_used() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", API_PATH, vec![json(200, serde_json::json!("zip"))]);
    let saved: Vec<_> = ["GH_TOKEN", "GITHUB_TOKEN"]
        .iter()
        .map(|k| (*k, std::env::var(k).ok()))
        .collect();
    std::env::set_var("GH_TOKEN", ENV_TOKEN);
    std::env::set_var("GITHUB_TOKEN", ENV_TOKEN);
    let store = empty_store(dir.path());
    let token = account_token(&store);
    let result = download(&server, &store).await;
    for (key, value) in saved {
        match value {
            Some(v) => std::env::set_var(key, v),
            None => std::env::remove_var(key),
        }
    }
    assert!(token.unwrap().is_none(), "环境变量不能当作账号令牌");
    // 归档直链 404 后回退匿名 API（成功），整个过程不带任何认证头。
    result.unwrap();
    assert!(auth_headers(&server).is_empty());
    assert_eq!(server.hits_to("GET", API_PATH).len(), 1);
}

#[test]
fn source_has_no_env_or_gh_lookup() {
    for src in [
        include_str!("thirdparty_github.rs"),
        include_str!("thirdparty.rs"),
    ] {
        assert!(!src.contains("env::var("), "不得读取环境变量");
        assert!(!src.contains("Command::new("), "不得调用外部命令（gh）");
    }
}

#[tokio::test]
async fn anonymous_denied_returns_account_required() {
    for status in [401_u16, 403, 404, 429] {
        let dir = tempfile::tempdir().unwrap();
        let server = MockServer::start().await;
        server.on("GET", ARCHIVE_PATH, vec![json(404, serde_json::json!({}))]);
        server.on("GET", API_PATH, vec![json(status, serde_json::json!({}))]);
        let err = download(&server, &empty_store(dir.path()))
            .await
            .unwrap_err();
        assert_eq!(err.code, forge_codes::ACCOUNT_REQUIRED, "status {status}");
        assert!(err.message.contains("代码托管账号"));
    }
}

#[tokio::test]
async fn anonymous_server_error_stays_op_failed() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", ARCHIVE_PATH, vec![json(500, serde_json::json!({}))]);
    server.on("GET", API_PATH, vec![json(502, serde_json::json!({}))]);
    let err = download(&server, &empty_store(dir.path()))
        .await
        .unwrap_err();
    assert_eq!(
        err.code,
        crate::commands::skills::types::codes::THIRDPARTY_OP_FAILED
    );
}

#[tokio::test]
async fn rejected_account_token_returns_token_invalid() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", API_PATH, vec![json(401, serde_json::json!({}))]);
    let err = download(&server, &store_with_account(dir.path()))
        .await
        .unwrap_err();
    assert_eq!(err.code, forge_codes::TOKEN_INVALID);
    assert!(!err.message.contains(ACCOUNT_TOKEN));
    // 有账号时不回退匿名直链。
    assert!(server.hits_to("GET", ARCHIVE_PATH).is_empty());
}

/// 响应体 `"zip"` 共 5 字节；上限 4 字节时必须中止并且不留临时文件。
const OVER_LIMIT: u64 = 4;

fn dir_is_empty(dir: &tempfile::TempDir) -> bool {
    std::fs::read_dir(dir.path()).unwrap().next().is_none()
}

#[tokio::test]
async fn oversized_zipball_with_account_aborts_and_leaves_no_file() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", API_PATH, vec![json(200, serde_json::json!("zip"))]);
    let store = store_with_account(dir.path());
    let (download_dir, result) = download_limited(&server, &store, OVER_LIMIT).await;
    assert_eq!(result.unwrap_err().code, "SKILL_INSTALL_ARCHIVE_TOO_LARGE");
    assert!(dir_is_empty(&download_dir), "超限后临时文件必须删除");
}

#[tokio::test]
async fn oversized_anonymous_archive_does_not_fall_back_to_api() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on(
        "GET",
        ARCHIVE_PATH,
        vec![json(200, serde_json::json!("zip"))],
    );
    server.on("GET", API_PATH, vec![json(200, serde_json::json!("zip"))]);
    let store = empty_store(dir.path());
    let (download_dir, result) = download_limited(&server, &store, OVER_LIMIT).await;
    assert_eq!(result.unwrap_err().code, "SKILL_INSTALL_ARCHIVE_TOO_LARGE");
    assert!(
        server.hits_to("GET", API_PATH).is_empty(),
        "超限不换路径重试"
    );
    assert!(dir_is_empty(&download_dir));
}

#[tokio::test]
async fn body_equal_to_limit_is_written_to_file() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", API_PATH, vec![json(200, serde_json::json!("zip"))]);
    let store = store_with_account(dir.path());
    let (_download_dir, result) = download_limited(&server, &store, OVER_LIMIT + 1).await;
    assert_eq!(result.unwrap(), b"\"zip\"");
}
