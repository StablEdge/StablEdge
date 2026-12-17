//! Q301：准入校验里对「代码托管」github.com 账号的检查——没有账号报 MISSING，探测超时 / 网络 / 平台出错
//! 只报 UNVERIFIED（不当作没有账号），通过时不报；问题里不带令牌。

use super::writeback_fixtures::{forge_store, FORGE_TOKEN, FORGE_USER};
use crate::forge::codes;
use crate::forge::store::{AccountStore, MemorySecretStore};
use crate::forge::tests_mock::{json as reply, MockServer};
use crate::issues::codes::{
    ISSUE_INTAKE_FORGE_ACCOUNT_MISSING, ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED,
};
use crate::issues::intake::credentials::IntakeCheckProblem;
use crate::issues::intake::forge_check::forge_problems_within;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;

const USER: &str = "/user";
/// 测试里的探测时限：远小于生产值，足够本机模拟服务回话。
const LIMIT: Duration = Duration::from_millis(2_000);
/// 卡住不回话的服务：用这个短时限验证超时分支。
const SHORT_LIMIT: Duration = Duration::from_millis(100);

fn only(problems: &[IntakeCheckProblem]) -> (&str, Option<&str>) {
    assert_eq!(problems.len(), 1, "{problems:?}");
    (problems[0].code.as_str(), problems[0].detail.as_deref())
}

fn assert_no_token(problems: &[IntakeCheckProblem]) {
    let text = serde_json::to_string(problems).unwrap();
    assert!(!text.contains(FORGE_TOKEN), "{text}");
}

#[tokio::test]
async fn no_github_account_is_reported_missing() {
    let dir = tempfile::tempdir().unwrap();
    let store = AccountStore::new(
        dir.path(),
        FORGE_USER.into(),
        Arc::new(MemorySecretStore::default()),
    );
    let problems = forge_problems_within(&store, LIMIT).await;
    assert_eq!(
        only(&problems),
        (
            ISSUE_INTAKE_FORGE_ACCOUNT_MISSING,
            Some(codes::ACCOUNT_REQUIRED)
        )
    );
}

#[tokio::test]
async fn reachable_github_account_reports_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on(
        "GET",
        USER,
        vec![reply(200, json!({ "login": "me-login" }))],
    );
    let store = forge_store(dir.path(), &server.base);
    assert!(forge_problems_within(&store, LIMIT).await.is_empty());
    assert_eq!(server.hits_to("GET", USER).len(), 1);
}

#[tokio::test]
async fn revoked_token_is_reported_missing() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on(
        "GET",
        USER,
        vec![reply(401, json!({ "message": "Bad credentials" }))],
    );
    let store = forge_store(dir.path(), &server.base);
    let problems = forge_problems_within(&store, LIMIT).await;
    assert_eq!(
        only(&problems),
        (
            ISSUE_INTAKE_FORGE_ACCOUNT_MISSING,
            Some(codes::TOKEN_INVALID)
        )
    );
    assert_no_token(&problems);
}

#[tokio::test]
async fn platform_error_is_unverified_not_missing() {
    let dir = tempfile::tempdir().unwrap();
    let server = MockServer::start().await;
    server.on("GET", USER, vec![reply(500, json!({ "message": "boom" }))]);
    let store = forge_store(dir.path(), &server.base);
    let problems = forge_problems_within(&store, LIMIT).await;
    assert_eq!(
        only(&problems),
        (
            ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED,
            Some(codes::API_FAILED)
        )
    );
    assert_no_token(&problems);
}

#[tokio::test]
async fn unreachable_platform_is_unverified_not_missing() {
    let dir = tempfile::tempdir().unwrap();
    // 先占一个端口再放掉：连过去被拒绝。
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let store = forge_store(dir.path(), &base);
    let problems = forge_problems_within(&store, LIMIT).await;
    assert_eq!(
        only(&problems),
        (ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED, Some(codes::NETWORK))
    );
    assert_no_token(&problems);
}

#[tokio::test]
async fn probe_that_never_answers_times_out_as_unverified() {
    let dir = tempfile::tempdir().unwrap();
    // 只接连接、从不回话的服务。
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let held = tokio::spawn(async move {
        let mut sockets = Vec::new();
        while let Ok((socket, _)) = listener.accept().await {
            sockets.push(socket);
        }
    });
    let store = forge_store(dir.path(), &base);
    let started = std::time::Instant::now();
    let problems = forge_problems_within(&store, SHORT_LIMIT).await;
    assert!(started.elapsed() < LIMIT, "超时应按给定时限返回");
    assert_eq!(
        only(&problems),
        (ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED, Some(codes::NETWORK))
    );
    held.abort();
}
