//! 回写编排（`sharing::writeback`）单测：mock 后端导出 + 预置内嵌浏览器读数 / 用户侧重读，
//! 断言回写计划里「写了什么」。单测里真正的 WebView2 写入不可用，只看计划。

use super::writeback::{TEST_PLANS, TEST_USER_SIDE};
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::cookies::CookieRecord;
use crate::agent_browser::service::cookie_io::TEST_EMBEDDED;
use crate::agent_browser::service::{open, sync_cookies_back, SharedState};
use crate::agent_browser::AgentBrowserState;
use std::sync::{Arc, Mutex};
use tokio::sync::RwLock;

const URL: &str = "https://a.example/";

fn cookie(name: &str, value: &str, domain: &str) -> CookieRecord {
    CookieRecord {
        name: name.into(),
        value: value.into(),
        domain: domain.into(),
        path: "/".into(),
        expires: None,
        http_only: true,
        secure: true,
        same_site: None,
        partition_key: None,
    }
}

/// 打开 `URL`（`embedded` 为 `Some` 时预置读数并建快照），再让后端导出 `exported`。
async fn opened(
    thread: &str,
    embedded: Option<Vec<CookieRecord>>,
    exported: Vec<CookieRecord>,
) -> (SharedState, tempfile::TempDir) {
    let tmp = tempfile::tempdir().unwrap();
    let mock = Arc::new(MockBackend {
        cookie_sync: true,
        exported_cookies: Mutex::new(exported),
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock).with_user_root(tmp.path().to_path_buf()),
    ));
    if let Some(records) = embedded {
        TEST_EMBEDDED.lock().unwrap().insert(thread.into(), records);
    }
    open(&state, thread, URL, false, false).await.unwrap();
    TEST_EMBEDDED.lock().unwrap().remove(thread);
    (state, tmp)
}

fn preset_user(thread: &str, records: Vec<CookieRecord>) {
    let mut users = TEST_USER_SIDE.lock().unwrap();
    users.insert(thread.into(), records);
}

fn planned(thread: &str) -> Option<Vec<String>> {
    let plans = TEST_PLANS.lock().unwrap();
    plans.get(thread).map(|(names, _)| names.clone())
}

#[tokio::test]
async fn without_snapshot_nothing_is_planned_or_written() {
    let thread = "wb-no-snapshot";
    // 单测里没有宿主：内嵌浏览器读取失败，不建快照。
    let (state, _tmp) = opened(thread, None, vec![cookie("sid", "agent", ".a.example")]).await;
    assert_eq!(sync_cookies_back(&state, thread).await, 0);
    assert_eq!(planned(thread), None);
}

#[tokio::test]
async fn only_new_cookies_are_planned_when_nothing_else_changed() {
    let thread = "wb-new-only";
    let user = vec![cookie("sid", "u1", ".a.example")];
    let exported = vec![
        cookie("sid", "u1", ".a.example"),
        cookie("ticket", "t", "a.example"),
    ];
    let (state, _tmp) = opened(thread, Some(user.clone()), exported).await;
    preset_user(thread, user);
    sync_cookies_back(&state, thread).await;
    let expected = vec!["ticket@a.example=t".to_string()];
    assert_eq!(planned(thread), Some(expected));
    let stats = TEST_PLANS.lock().unwrap()[thread].1.clone();
    assert_eq!((stats.added, stats.unchanged, stats.host_only), (1, 1, 1));
}

#[tokio::test]
async fn unchanged_cookies_are_not_planned_even_without_user_side() {
    let thread = "wb-unchanged";
    let user = vec![cookie("sid", "u1", ".a.example")];
    let (state, _tmp) = opened(thread, Some(user.clone()), user).await;
    // 没有候选时不重读用户侧，也不写。
    assert_eq!(sync_cookies_back(&state, thread).await, 0);
    assert_eq!(planned(thread), Some(Vec::new()));
}

#[tokio::test]
async fn user_side_changes_during_the_run_are_kept() {
    let thread = "wb-user-changed";
    let at_import = vec![cookie("sid", "u1", ".a.example")];
    let exported = vec![cookie("sid", "agent", ".a.example")];
    let (state, _tmp) = opened(thread, Some(at_import), exported).await;
    let user_now = vec![cookie("sid", "u2", ".a.example")];
    preset_user(thread, user_now);
    assert_eq!(sync_cookies_back(&state, thread).await, 0);
    assert_eq!(planned(thread), Some(Vec::new()));
    assert_eq!(TEST_PLANS.lock().unwrap()[thread].1.user_changed, 1);
}

#[tokio::test]
async fn agent_changed_cookie_is_planned_when_user_side_untouched() {
    let thread = "wb-agent-changed";
    let at_import = vec![cookie("sid", "u1", ".a.example")];
    let exported = vec![cookie("sid", "agent", ".a.example")];
    let (state, _tmp) = opened(thread, Some(at_import.clone()), exported).await;
    preset_user(thread, at_import);
    sync_cookies_back(&state, thread).await;
    let expected = vec!["sid@.a.example=agent".to_string()];
    assert_eq!(planned(thread), Some(expected));
}
