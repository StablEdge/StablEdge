//! 41-3 拉取取凭据经共用的 `for_github`：只认代码托管账号，拉取前把账号的 login 写回设置；保险箱里
//! 旧的 GitHub 同步令牌（Q-159 起停用）存着也不拿去拉、不删。防回环：自己（凭据身份）发的带回写
//! 标记、又 @ 了自己的评论不会再进待接入。
//!
//! 旧令牌在任务同步的保险箱里，只有团队版有；StablEdge Me 档不跑「旧令牌还存着」的两个用例。

use super::fixtures::NOW;
#[cfg(not(feature = "me"))]
use super::intake_fixtures::ME;
use super::intake_fixtures::{memory_secrets, save, settings_with, ALICE};
use super::writeback_fixtures::{
    forge_store, mock_endpoints, run_tick_with, FORGE_LOGIN, FORGE_TOKEN, SYNC_PAT,
};
#[cfg(not(feature = "me"))]
use super::writeback_fixtures::{legacy_token_kept, pat_secrets};
use crate::forge::tests_mock::{json as reply, MockServer};
#[cfg(not(feature = "me"))]
use crate::issues::forge_credential_constants::CRED_NONE;
use crate::issues::intake::settings::{self, WILDCARD};
use crate::issues::intake::types::IntakeMode;
use crate::issues::store as issue_store;
use crate::issues::sync_shared::marker::comment_marker;
use serde_json::{json, Value};
use std::path::Path;

const ISSUES_PATH: &str = "/repos/acme/app/issues";
const COMMENTS_PATH: &str = "/repos/acme/app/issues/comments";
/// 与 `NOW`（1e9 毫秒）同一时刻。
const CREATED: &str = "1970-01-12T13:46:40Z";
const OLD_LOGIN: &str = "old-login";
const EFFECT_ID: &str = "wb_echo_1";

fn comment(id: u64, actor: &str, body: &str) -> Value {
    json!({
        "id": id,
        "body": body,
        "html_url": format!("https://github.com/acme/app/issues/7#issuecomment-{id}"),
        "issue_url": "https://api.github.com/repos/acme/app/issues/7",
        "created_at": CREATED,
        "updated_at": CREATED,
        "user": {"login": actor, "type": "User"},
    })
}

async fn server_with(comments: Vec<Value>) -> MockServer {
    let server = MockServer::start().await;
    server.on("GET", ISSUES_PATH, vec![reply(200, json!([]))]);
    server.on(
        "GET",
        COMMENTS_PATH,
        vec![reply(200, Value::Array(comments))],
    );
    server
}

/// 接单设置：拉 `acme/app`，记下的 login 是 `login`；名单放开给任何人（只靠本人判定挡回环）。
fn setup(root: &Path, login: &str) {
    let mut s = settings_with(IntakeMode::Observe);
    s.github.login = login.into();
    s.allowlist = vec![format!("github:{WILDCARD}")];
    save(&issue_store::open(root).unwrap(), &s);
}

fn auth_of_pull(server: &MockServer) -> String {
    let hits = server.hits_to("GET", COMMENTS_PATH);
    hits[0].headers["authorization"]
        .to_str()
        .unwrap()
        .to_owned()
}

fn stored_login(root: &Path) -> String {
    settings::load(&issue_store::open(root).unwrap())
        .unwrap()
        .github
        .login
}

/// 回写评论：正文 @ 了 `login`，末尾带回写标记。
fn echo_of(login: &str) -> String {
    format!("@{login} 已处理，见 PR #9\n\n{}", comment_marker(EFFECT_ID))
}

#[tokio::test]
async fn pull_uses_forge_account_and_follows_its_login() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path(), OLD_LOGIN);
    let server = server_with(Vec::new()).await;
    let forge = forge_store(dir.path(), &server.base);
    let endpoints = mock_endpoints(&server.base);
    #[cfg(not(feature = "me"))]
    let secrets = pat_secrets();
    #[cfg(feature = "me")]
    let secrets = memory_secrets();
    let report = run_tick_with(dir.path(), &secrets, &endpoints, Some(&forge), NOW).await;
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(auth_of_pull(&server), format!("Bearer {FORGE_TOKEN}"));
    assert_eq!(stored_login(dir.path()), FORGE_LOGIN);
    #[cfg(not(feature = "me"))]
    assert!(legacy_token_kept(&secrets));
}

/// 以前：只有同步令牌时，接单列表里的仓库用它拉。现在不拉：报「去连代码托管账号」，一个请求都不发，
/// 旧令牌原样留着，设置里的 login 不动。
#[cfg(not(feature = "me"))]
#[tokio::test]
async fn pull_with_only_the_legacy_token_reports_and_sends_nothing() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path(), OLD_LOGIN);
    let server = server_with(Vec::new()).await;
    let endpoints = mock_endpoints(&server.base);
    let secrets = pat_secrets();
    let report = run_tick_with(dir.path(), &secrets, &endpoints, None, NOW).await;
    assert!(server.hits().is_empty());
    assert_eq!(report.errors.len(), 1, "{:?}", report.errors);
    assert!(report.errors[0].contains(CRED_NONE), "{:?}", report.errors);
    assert!(!report.errors[0].contains(SYNC_PAT));
    assert_eq!(stored_login(dir.path()), OLD_LOGIN);
    assert!(legacy_token_kept(&secrets));
}

#[tokio::test]
async fn pull_without_credential_reports_and_sends_nothing() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path(), OLD_LOGIN);
    let server = server_with(Vec::new()).await;
    let endpoints = mock_endpoints(&server.base);
    let report = run_tick_with(dir.path(), &memory_secrets(), &endpoints, None, NOW).await;
    assert!(server.hits().is_empty());
    assert_eq!(report.errors.len(), 1, "{:?}", report.errors);
    assert!(!report.errors[0].contains(SYNC_PAT) && !report.errors[0].contains(FORGE_TOKEN));
}

/// 防回环（代码托管账号）：设置里还是旧 login，回写评论的作者是代码托管账号；拉取前写回 login，
/// 这条评论按本人发的挡掉。同一轮里别人 @ 我的评论照常进待接入。
#[tokio::test]
async fn forge_writeback_echo_is_not_queued_again() {
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path(), OLD_LOGIN);
    let server = server_with(vec![
        comment(1, FORGE_LOGIN, &echo_of(FORGE_LOGIN)),
        comment(2, ALICE, &format!("@{FORGE_LOGIN} 顺便看下注册页")),
    ])
    .await;
    let forge = forge_store(dir.path(), &server.base);
    let endpoints = mock_endpoints(&server.base);
    let report = run_tick_with(dir.path(), &memory_secrets(), &endpoints, Some(&forge), NOW).await;
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.queued.len(), 1, "只有别人的那条进待接入");
}

/// 防回环（设置里的 login 已经是账号的 login，保险箱里还留着旧令牌）：回写评论按本人发的挡掉，
/// 拉取用的是账号的令牌，不是旧令牌。
#[cfg(not(feature = "me"))]
#[tokio::test]
async fn writeback_echo_is_not_queued_again_with_the_legacy_token_still_stored() {
    // 夹具里 `ME` 与代码托管账号的 login 是同一个值。
    let dir = tempfile::tempdir().unwrap();
    setup(dir.path(), ME);
    let server = server_with(vec![
        comment(1, ME, &echo_of(ME)),
        comment(2, ALICE, &format!("@{ME} 顺便看下注册页")),
    ])
    .await;
    let forge = forge_store(dir.path(), &server.base);
    let endpoints = mock_endpoints(&server.base);
    let secrets = pat_secrets();
    let report = run_tick_with(dir.path(), &secrets, &endpoints, Some(&forge), NOW).await;
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.queued.len(), 1, "只有别人的那条进待接入");
    assert_eq!(auth_of_pull(&server), format!("Bearer {FORGE_TOKEN}"));
    assert_eq!(stored_login(dir.path()), ME);
    assert!(legacy_token_kept(&secrets));
}
