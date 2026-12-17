//! Q396：外部任务会话不共享登录态。agent 浏览器（mock 后端）× exec_cap 推导，推导走真实任务库与
//! `user.db`。`cookie_sync: true` 的 mock 等同有系统 Edge，`false` 等同回落内嵌 WebView2。

use super::exec_cap_tests::{external_issue, release};
use super::fixtures::{db, AGENT};
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::cookies::{notes, CookieRecord};
use crate::agent_browser::service::external::test_hooks;
use crate::agent_browser::service::{self, SharedState};
use crate::agent_browser::{profile, AgentBrowserError, AgentBrowserState};
use crate::issues::constants::ISSUES_DB_FILE;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::RwLock;

/// 本人会话：在 `user.db` 里是根会话，不在任何外部任务的归属链上。
const OWN: &str = "thread-own";
const URL: &str = "https://a.example/";

enum Origin {
    /// 外部任务派给 [`AGENT`]，没放开（`no_exec`）。
    Capped,
    /// 外部任务派给 [`AGENT`]，本人已放开（`local_edit`）。
    Released,
    /// 任务库坏了，推导失败（查不清 → `no_exec`）。
    Unreadable,
}

fn cookie() -> CookieRecord {
    CookieRecord {
        name: "sid".into(),
        value: "secret".into(),
        domain: ".a.example".into(),
        path: "/".into(),
        expires: None,
        http_only: true,
        secure: true,
        same_site: None,
        partition_key: None,
    }
}

fn register(dir: &Path) {
    let users = crate::storage::db::open_user_db(dir).unwrap();
    for thread in [AGENT, OWN] {
        users
            .execute(
                "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', '1')",
                [thread],
            )
            .unwrap();
    }
}

fn world(origin: Origin) -> tempfile::TempDir {
    let (dir, mut conn) = db();
    let (intake_id, issue_id) = external_issue(&mut conn);
    if matches!(origin, Origin::Released) {
        release(&conn, &intake_id, &issue_id);
    }
    drop(conn);
    register(dir.path());
    if matches!(origin, Origin::Unreadable) {
        std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    }
    dir
}

/// 本人会话的世界：同样有一条派给 [`AGENT`] 的外部任务，但 [`OWN`] 不在它的归属链上。
fn own_world() -> tempfile::TempDir {
    world(Origin::Capped)
}

fn browser(dir: &Path, edge: bool) -> (SharedState, Arc<MockBackend>) {
    let mock = Arc::new(MockBackend {
        cookie_sync: edge,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(dir.to_path_buf()),
    ));
    (state, mock)
}

fn count(mock: &MockBackend, prefix: &str) -> usize {
    mock.calls()
        .iter()
        .filter(|c| c.starts_with(prefix))
        .count()
}

/// 有 Edge：照常打开，但用空白独立 profile，不读内嵌 Cookie、注入 0 条、不回写，带跳过提示。
async fn assert_skipped(origin: Origin) {
    let dir = world(origin);
    let (state, mock) = browser(dir.path(), true);
    test_hooks::preset_embedded(AGENT, vec![cookie()]);
    let opened = service::open(&state, AGENT, URL, false, false)
        .await
        .unwrap();
    let notice = opened.notice.unwrap_or_default();
    assert!(
        notice.contains(notes::CODE_SKIPPED_EXTERNAL_TASK),
        "{notice}"
    );
    assert!(!notice.contains("secret"));
    assert_eq!(test_hooks::embedded_reads(dir.path()), 0, "读了内嵌浏览器");
    assert_eq!(count(&mock, "set_cookies"), 0, "{:?}", mock.calls());
    let blank = profile::external_profile_dir(dir.path(), AGENT);
    let isolated = format!("profile:{AGENT}:{}", blank.display());
    assert!(mock.calls().contains(&isolated), "{:?}", mock.calls());
    assert_eq!(service::sync_cookies_back(&state, AGENT).await, 0);
    service::close(&state, AGENT, false).await.unwrap();
    assert_eq!(count(&mock, "get_cookies"), 0, "{:?}", mock.calls());
}

#[tokio::test]
async fn capped_session_gets_no_login_state() {
    assert_skipped(Origin::Capped).await;
}

#[tokio::test]
async fn released_session_still_gets_no_login_state() {
    assert_skipped(Origin::Released).await;
}

#[tokio::test]
async fn derive_failure_gets_no_login_state() {
    assert_skipped(Origin::Unreadable).await;
}

#[tokio::test]
async fn own_session_still_shares_login_state() {
    let dir = own_world();
    let (state, mock) = browser(dir.path(), true);
    test_hooks::preset_embedded(OWN, vec![cookie()]);
    let opened = service::open(&state, OWN, URL, false, false).await.unwrap();
    let notice = opened.notice.unwrap_or_default();
    assert!(notice.contains(notes::CODE_INJECTED), "{notice}");
    assert!(!notice.contains(notes::CODE_SKIPPED_EXTERNAL_TASK));
    assert!(test_hooks::embedded_reads(dir.path()) >= 1);
    assert_eq!(count(&mock, "set_cookies"), 1, "{:?}", mock.calls());
    assert!(mock.calls().contains(&format!("profile:{OWN}:none")));
    // 回写会去导出 agent 浏览器的 Cookie（单测里没有内嵌浏览器可写，条数为 0）。
    service::sync_cookies_back(&state, OWN).await;
    assert_eq!(count(&mock, "get_cookies"), 1, "{:?}", mock.calls());
}

/// 没有 Edge：外部任务会话（含推导失败）直接拒绝，后端一次都不打开。
async fn assert_refused_without_edge(origin: Origin) {
    let dir = world(origin);
    let (state, mock) = browser(dir.path(), false);
    let err = service::open(&state, AGENT, URL, false, false)
        .await
        .unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Unsupported(m)
            if m.contains(notes::CODE_EXTERNAL_NO_ISOLATED_BROWSER)),
        "{err}"
    );
    assert_eq!(count(&mock, "open:"), 0, "{:?}", mock.calls());
    assert!(state.read().await.session_for_thread(AGENT).is_none());
}

#[tokio::test]
async fn no_edge_capped_session_is_refused() {
    assert_refused_without_edge(Origin::Capped).await;
}

#[tokio::test]
async fn no_edge_derive_failure_is_refused() {
    assert_refused_without_edge(Origin::Unreadable).await;
}

#[tokio::test]
async fn no_edge_own_session_opens() {
    let dir = own_world();
    let (state, mock) = browser(dir.path(), false);
    service::open(&state, OWN, URL, false, false).await.unwrap();
    assert_eq!(count(&mock, "open:"), 1);
}

/// 先以本人会话打开（共享 profile），之后才派成外部任务：下一个动作关掉旧浏览器并要求重开。
#[tokio::test]
async fn session_turning_external_drops_shared_browser() {
    let (dir, mut conn) = db();
    register(dir.path());
    let (state, mock) = browser(dir.path(), true);
    service::open(&state, AGENT, URL, false, false)
        .await
        .unwrap();
    external_issue(&mut conn);
    let err = service::click(&state, AGENT, None, "#go")
        .await
        .unwrap_err();
    assert!(
        matches!(&err, AgentBrowserError::Unsupported(m)
            if m.contains(notes::CODE_EXTERNAL_SESSION_RESET)),
        "{err}"
    );
    assert!(mock.calls().contains(&format!("close_all:{AGENT}")));
    assert!(state.read().await.session_for_thread(AGENT).is_none());
    assert_eq!(count(&mock, "click:"), 0);
}
