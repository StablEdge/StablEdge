//! cloud_drive 的单元测试：307 白名单、跟随不带凭据、签名过期重取、流式落盘与目标路径。

use super::codes;
use super::download::{download_object, fetch_attachment, target_path, MAX_RESIGN_ATTEMPTS};
use super::redirect::RedirectPolicy;
use crate::commands::file_manager::cloud_open::fetch::Session;
use crate::forge::tests_mock::{json, MockServer};
use reqwest::Url;
use serde_json::json as j;
use std::sync::atomic::AtomicBool;

const UUID: &str = "0123456789abcdef0123456789abcdef";
const TOKEN: &str = "lease-token-secret";
const DOWNLOAD_PATH: &str = "/api/v1/storage";
const SIGNED_PATH: &str = "/bucket/key.bin";

fn url(raw: &str) -> Url {
    Url::parse(raw).unwrap()
}

fn session(base: &str) -> Session {
    Session {
        client: reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap(),
        base_url: base.to_string(),
        token: TOKEN.to_string(),
        device_id: "device-1".to_string(),
    }
}

fn follow() -> reqwest::Client {
    super::session::follow_client().unwrap()
}

/// 本机 mock 服务的主机:端口（如 `127.0.0.1:54321`），用作部署覆盖的白名单项。
fn host_port(server: &MockServer) -> String {
    server.base.trim_start_matches("http://").to_string()
}

// ---- 白名单 ----

#[test]
fn default_policy_accepts_oss_hosts_by_label() {
    let policy = RedirectPolicy::with_hosts("");
    for ok in [
        "https://bucket.oss-cn-shanghai.aliyuncs.com/k?Signature=x",
        "https://my-bucket.oss-accelerate.aliyuncs.com/k",
        "https://BUCKET.OSS-CN-HANGZHOU.ALIYUNCS.COM/k",
    ] {
        assert!(policy.check(&url(ok)).is_ok(), "{ok}");
    }
}

#[test]
fn default_policy_rejects_lookalikes() {
    let policy = RedirectPolicy::with_hosts("");
    for bad in [
        "https://evilaliyuncs.com/k",
        "https://bucket.evilaliyuncs.com/k",
        "https://bucket.cdn.aliyuncs.com/k",
        "https://oss-cn-shanghai.aliyuncs.com/k",
        "https://a.b.oss-cn-shanghai.aliyuncs.com/k",
        "https://bucket.oss-.aliyuncs.com/k",
        "https://bucket.oss-cn-shanghai.aliyuncs.com.evil.com/k",
        "https://example.com/k",
    ] {
        assert_eq!(
            policy.check(&url(bad)),
            Err(codes::CLOUD_DRIVE_REDIRECT_BLOCKED),
            "{bad}"
        );
    }
}

#[test]
fn http_is_insecure_and_userinfo_is_blocked() {
    let policy = RedirectPolicy::with_hosts("");
    assert_eq!(
        policy.check(&url("http://bucket.oss-cn-shanghai.aliyuncs.com/k")),
        Err(codes::CLOUD_DRIVE_REDIRECT_INSECURE)
    );
    assert_eq!(
        policy.check(&url(
            "https://user:pw@bucket.oss-cn-shanghai.aliyuncs.com/k"
        )),
        Err(codes::CLOUD_DRIVE_REDIRECT_BLOCKED)
    );
}

#[test]
fn deployment_override_replaces_default() {
    let policy = RedirectPolicy::with_hosts(" files.corp.example , 10.0.0.8:9000 ");
    assert!(policy.check(&url("https://files.corp.example/b/k")).is_ok());
    assert!(policy
        .check(&url("https://10.0.0.8:9000/bucket/key"))
        .is_ok());
    // 端口不符、不带端口、子域都不算。
    assert!(policy
        .check(&url("https://10.0.0.8:9001/bucket/key"))
        .is_err());
    assert!(policy.check(&url("https://10.0.0.8/bucket/key")).is_err());
    assert!(policy
        .check(&url("https://x.files.corp.example/k"))
        .is_err());
    // 覆盖后默认 OSS 规则不再生效。
    assert!(policy
        .check(&url("https://bucket.oss-cn-shanghai.aliyuncs.com/k"))
        .is_err());
    assert_eq!(
        policy.check(&url("http://files.corp.example/k")),
        Err(codes::CLOUD_DRIVE_REDIRECT_INSECURE)
    );
}

// ---- 跟随 ----

#[tokio::test]
async fn direct_200_streams_without_redirect() {
    let server = MockServer::start().await;
    server.on("GET", DOWNLOAD_PATH, vec![json(200, j!("hello"))]);
    let response = fetch_attachment(
        &session(&server.base),
        &follow(),
        &RedirectPolicy::with_hosts(""),
        UUID,
    )
    .await
    .unwrap();
    assert_eq!(response.text().await.unwrap(), "\"hello\"");
    let hits = server.hits_to("GET", DOWNLOAD_PATH);
    assert_eq!(hits.len(), 1);
    assert!(hits[0].query.contains("disposition=attachment"));
}

#[tokio::test]
async fn redirect_follows_once_without_credentials() {
    let server = MockServer::start().await;
    let signed = format!("{}{SIGNED_PATH}?Signature=abc", server.base);
    server.on(
        "GET",
        DOWNLOAD_PATH,
        vec![json(307, j!(null)).header("location", &signed)],
    );
    server.on("GET", SIGNED_PATH, vec![json(200, j!("bytes"))]);
    let policy = RedirectPolicy::insecure_for_tests(&host_port(&server));
    let response = fetch_attachment(&session(&server.base), &follow(), &policy, UUID)
        .await
        .unwrap();
    assert!(response.status().is_success());
    let storage_hit = &server.hits_to("GET", DOWNLOAD_PATH)[0];
    assert!(storage_hit.headers.get("authorization").is_some());
    let signed_hit = &server.hits_to("GET", SIGNED_PATH)[0];
    assert!(signed_hit.headers.get("authorization").is_none());
    assert!(signed_hit.headers.get("x-device-id").is_none());
    let all_headers = format!("{:?}", signed_hit.headers);
    assert!(!all_headers.contains(TOKEN));
}

#[tokio::test]
async fn redirect_to_unlisted_host_is_rejected_before_request() {
    let server = MockServer::start().await;
    let signed = format!("{}{SIGNED_PATH}", server.base);
    server.on(
        "GET",
        DOWNLOAD_PATH,
        vec![json(307, j!(null)).header("location", &signed)],
    );
    let policy = RedirectPolicy::insecure_for_tests("other.example:1");
    let err = fetch_attachment(&session(&server.base), &follow(), &policy, UUID)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CLOUD_DRIVE_REDIRECT_BLOCKED);
    assert!(!err.message.contains("Signature"));
    assert!(server.hits_to("GET", SIGNED_PATH).is_empty());
}

#[tokio::test]
async fn http_redirect_is_rejected_with_insecure_code() {
    let server = MockServer::start().await;
    let signed = format!("{}{SIGNED_PATH}", server.base);
    server.on(
        "GET",
        DOWNLOAD_PATH,
        vec![json(307, j!(null)).header("location", &signed)],
    );
    let policy = RedirectPolicy::with_hosts(&host_port(&server));
    let err = fetch_attachment(&session(&server.base), &follow(), &policy, UUID)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CLOUD_DRIVE_REDIRECT_INSECURE);
    assert!(server.hits_to("GET", SIGNED_PATH).is_empty());
}

#[tokio::test]
async fn second_redirect_is_rejected() {
    let server = MockServer::start().await;
    let signed = format!("{}{SIGNED_PATH}", server.base);
    let again = format!("{}/again", server.base);
    server.on(
        "GET",
        DOWNLOAD_PATH,
        vec![json(307, j!(null)).header("location", &signed)],
    );
    server.on(
        "GET",
        SIGNED_PATH,
        vec![json(302, j!(null)).header("location", &again)],
    );
    let policy = RedirectPolicy::insecure_for_tests(&host_port(&server));
    let err = fetch_attachment(&session(&server.base), &follow(), &policy, UUID)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CLOUD_DRIVE_REDIRECT_BLOCKED);
    assert!(server.hits_to("GET", "/again").is_empty());
}

#[tokio::test]
async fn expired_signature_refetches_once_then_succeeds() {
    let server = MockServer::start().await;
    let signed = format!("{}{SIGNED_PATH}", server.base);
    server.on(
        "GET",
        DOWNLOAD_PATH,
        vec![json(307, j!(null)).header("location", &signed)],
    );
    server.on(
        "GET",
        SIGNED_PATH,
        vec![json(403, j!({})), json(200, j!("ok"))],
    );
    let policy = RedirectPolicy::insecure_for_tests(&host_port(&server));
    let response = fetch_attachment(&session(&server.base), &follow(), &policy, UUID)
        .await
        .unwrap();
    assert!(response.status().is_success());
    assert_eq!(server.hits_to("GET", DOWNLOAD_PATH).len(), 2);
}

#[tokio::test]
async fn expired_signature_beyond_limit_fails() {
    let server = MockServer::start().await;
    let signed = format!("{}{SIGNED_PATH}", server.base);
    server.on(
        "GET",
        DOWNLOAD_PATH,
        vec![json(307, j!(null)).header("location", &signed)],
    );
    server.on("GET", SIGNED_PATH, vec![json(403, j!({}))]);
    let policy = RedirectPolicy::insecure_for_tests(&host_port(&server));
    let err = fetch_attachment(&session(&server.base), &follow(), &policy, UUID)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CLOUD_DRIVE_DOWNLOAD_FAILED);
    assert_eq!(
        server.hits_to("GET", DOWNLOAD_PATH).len(),
        MAX_RESIGN_ATTEMPTS + 1
    );
}

// ---- 落盘 ----

#[tokio::test]
async fn download_writes_target_and_cleans_part() {
    let server = MockServer::start().await;
    server.on("GET", DOWNLOAD_PATH, vec![json(200, j!("payload"))]);
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("sub").join("a.txt");
    let cancel = AtomicBool::new(false);
    let policy = RedirectPolicy::with_hosts("");
    let n = download_object(
        &session(&server.base),
        &policy,
        UUID,
        &target,
        1024,
        &cancel,
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"\"payload\"");
    assert_eq!(n, 9);
    assert!(!dir.path().join("sub").join("a.txt.part").exists());
}

#[tokio::test]
async fn download_over_limit_removes_part() {
    let server = MockServer::start().await;
    server.on("GET", DOWNLOAD_PATH, vec![json(200, j!("payload"))]);
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("a.txt");
    let cancel = AtomicBool::new(false);
    let policy = RedirectPolicy::with_hosts("");
    let err = download_object(
        &session(&server.base),
        &policy,
        UUID,
        &target,
        3,
        &cancel,
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, codes::CLOUD_DRIVE_TOO_LARGE);
    assert!(!target.exists());
    assert!(!dir.path().join("a.txt.part").exists());
}

#[test]
fn target_path_uses_safe_unique_name_in_directory() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(
        target_path(dir.path(), "../报告.docx"),
        dir.path().join("报告.docx")
    );
    std::fs::write(dir.path().join("报告.docx"), b"x").unwrap();
    assert_eq!(
        target_path(dir.path(), "报告.docx"),
        dir.path().join("报告 (1).docx")
    );
    let file = dir.path().join("指定.bin");
    assert_eq!(target_path(&file, "其他.docx"), file);
}
