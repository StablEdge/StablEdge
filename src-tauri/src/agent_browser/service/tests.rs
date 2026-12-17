//! service 层单测（mock backend 下的会话簿记、URL 校验、Cookie 同步门禁）。

use super::*;
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::{AgentBrowserError, AgentBrowserState, DEFAULT_OPEN_URL};
use std::sync::Arc;
use tokio::sync::RwLock;

fn state_with_mock() -> (SharedState, Arc<MockBackend>) {
    let mock = Arc::new(MockBackend::default());
    let state: SharedState = Arc::new(RwLock::new(AgentBrowserState::with_backend(mock.clone())));
    (state, mock)
}

#[test]
fn normalize_url_adds_https_scheme() {
    assert_eq!(
        normalize_url("example.com").unwrap(),
        "https://example.com/"
    );
}

#[test]
fn normalize_url_keeps_allowed_schemes() {
    assert_eq!(normalize_url("about:blank").unwrap(), "about:blank");
    assert!(normalize_url("https://example.com/a?b=1").is_ok());
}

#[test]
fn normalize_url_blank_falls_back_to_default() {
    assert_eq!(normalize_url("   ").unwrap(), DEFAULT_OPEN_URL);
}

#[test]
fn normalize_url_rejects_disallowed_scheme() {
    assert!(matches!(
        normalize_url("javascript:alert(1)"),
        Err(AgentBrowserError::Validation(_))
    ));
}

#[tokio::test]
async fn resolve_target_prefers_explicit_then_active() {
    let (state, _) = state_with_mock();
    open(&state, "t1", "https://a.example", false, false)
        .await
        .unwrap();
    let second = open(&state, "t1", "https://b.example", true, false)
        .await
        .unwrap()
        .tab_id;
    assert_eq!(resolve_target(&state, "t1", None).await.unwrap(), second);
    assert_eq!(
        resolve_target(&state, "t1", Some("mock-tab-1"))
            .await
            .unwrap(),
        "mock-tab-1"
    );
}

#[tokio::test]
async fn resolve_target_never_falls_back_to_user_tab() {
    let (state, _) = state_with_mock();
    state.write().await.note_visibility("user-tab", true);
    assert!(matches!(
        resolve_target(&state, "t1", None).await,
        Err(AgentBrowserError::NoTarget(_))
    ));
}

#[tokio::test]
async fn resolve_target_rejects_foreign_tab() {
    let (state, _) = state_with_mock();
    open(&state, "t1", "https://a.example", false, false)
        .await
        .unwrap();
    assert!(matches!(
        resolve_target(&state, "t1", Some("someone-else")).await,
        Err(AgentBrowserError::Validation(_))
    ));
}

#[tokio::test]
async fn resolve_target_validates_thread_id() {
    let (state, _) = state_with_mock();
    assert!(matches!(
        resolve_target(&state, "../escape", None).await,
        Err(AgentBrowserError::Validation(_))
    ));
}

#[tokio::test]
async fn open_reuses_active_tab_unless_new_tab() {
    let (state, mock) = state_with_mock();
    let first = open(&state, "t1", "example.com", false, false)
        .await
        .unwrap()
        .tab_id;
    let again = open(&state, "t1", "example.org", false, false)
        .await
        .unwrap()
        .tab_id;
    assert_eq!(first, again);
    let fresh = open(&state, "t1", "example.net", true, false)
        .await
        .unwrap()
        .tab_id;
    assert_ne!(first, fresh);
    let tabs = list_tabs(&state, "t1").await.unwrap();
    assert_eq!(tabs.tabs.len(), 2);
    assert_eq!(tabs.active_tab.as_deref(), Some(fresh.as_str()));
    assert!(mock.calls()[0].starts_with("open:t1:https://example.com/:None"));
}

#[tokio::test]
async fn open_after_backend_restart_drops_stale_tabs_and_forwards_notice() {
    let (state, mock) = state_with_mock();
    let a = open(&state, "t1", "a.example", false, false)
        .await
        .unwrap()
        .tab_id;
    let b = open(&state, "t1", "b.example", true, false)
        .await
        .unwrap()
        .tab_id;
    assert_eq!(list_tabs(&state, "t1").await.unwrap().tabs.len(), 2);

    *mock.restart_on_next_open.lock().unwrap() = true;
    let result = open(&state, "t1", "blocked.example", false, false)
        .await
        .unwrap();
    assert!(result.notice.as_deref().unwrap().contains("antibot"));
    assert_ne!(result.tab_id, a);
    assert_ne!(result.tab_id, b);

    // 旧标签簿记全部作废，只剩重启后的新标签且为活动标签。
    let tabs = list_tabs(&state, "t1").await.unwrap();
    assert_eq!(tabs.tabs.len(), 1);
    assert_eq!(tabs.tabs[0].tab_id, result.tab_id);
    assert_eq!(tabs.active_tab.as_deref(), Some(result.tab_id.as_str()));
    // 旧 tab_id 不再属于本对话。
    assert!(matches!(
        click(&state, "t1", Some(&a), "#x").await,
        Err(AgentBrowserError::Validation(_))
    ));
    // 用户曾访问过的主机仍保留（Cookie 回写依赖）。
    let guard = state.read().await;
    let hosts = guard.session_for_thread("t1").unwrap().touched_hosts;
    assert!(hosts.iter().any(|h| h == "a.example"));
    assert!(hosts.iter().any(|h| h == "blocked.example"));
}

#[tokio::test]
async fn actions_delegate_to_backend_with_resolved_tab() {
    let (state, mock) = state_with_mock();
    let tab = open(&state, "t1", "example.com", false, false)
        .await
        .unwrap()
        .tab_id;
    click(&state, "t1", None, "#go").await.unwrap();
    type_text(&state, "t1", None, "#q", "hi").await.unwrap();
    *mock.eval_result.lock().unwrap() = Some(r#"{"ok":true,"value":"hello"}"#.to_string());
    assert_eq!(get_text(&state, "t1", None, "body").await.unwrap(), "hello");
    assert_eq!(
        execute_js(&state, "t1", None, "1+1").await.unwrap(),
        "hello"
    );
    let calls = mock.calls();
    assert!(calls.contains(&format!("click:t1:{tab}:#go")));
    assert!(calls.contains(&format!("type:t1:{tab}:#q:hi")));
}

#[tokio::test]
async fn screenshot_writes_png_under_thread_out_dir() {
    let (state, _) = state_with_mock();
    open(&state, "t1", "example.com", false, false)
        .await
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let outcome = screenshot(&state, dir.path(), "t1", None).await.unwrap();
    assert!(outcome
        .stored_path
        .replace('\\', "/")
        .starts_with("t1/out/browser-"));
    assert!(std::path::Path::new(&outcome.path).exists());
    assert!(outcome.file_size > 0);
}

#[tokio::test]
async fn close_tab_and_close_release_backend() {
    let (state, mock) = state_with_mock();
    let a = open(&state, "t1", "a.example", false, false)
        .await
        .unwrap()
        .tab_id;
    let b = open(&state, "t1", "b.example", true, false)
        .await
        .unwrap()
        .tab_id;
    switch_tab(&state, "t1", &a).await.unwrap();
    close_tab(&state, "t1", None).await.unwrap();
    assert_eq!(resolve_target(&state, "t1", None).await.unwrap(), b);
    close_tab(&state, "t1", None).await.unwrap();
    assert!(state.read().await.session_for_thread("t1").is_none());
    let calls = mock.calls();
    assert!(calls.contains(&format!("close_tab:t1:{a}")));
    assert!(calls.contains(&"close_all:t1".to_string()));

    // 无会话时 close 幂等且不调后端。
    let before = mock.calls().len();
    close(&state, "t1", false).await.unwrap();
    assert_eq!(mock.calls().len(), before);
}

#[tokio::test]
async fn cookie_sync_skipped_without_user_root_or_support() {
    // 无 user_root → 不同步；后端不支持 → 不同步。
    let (state, mock) = state_with_mock();
    open(&state, "t1", "https://a.example", false, false)
        .await
        .unwrap();
    close(&state, "t1", false).await.unwrap();
    assert!(!mock.calls().iter().any(|c| c.starts_with("get_cookies")));
    assert!(!mock.calls().iter().any(|c| c.starts_with("set_cookies")));
}

#[tokio::test]
async fn cookie_write_back_respects_login_sharing_switch() {
    let tmp = tempfile::tempdir().unwrap();
    let mock = Arc::new(MockBackend {
        cookie_sync: true,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(tmp.path().to_path_buf()),
    ));
    // 默认开：close 时会向后端导出 Cookie（WebView2 不可用时回写只记 warn）。
    open(&state, "t1", "https://a.example", false, false)
        .await
        .unwrap();
    close(&state, "t1", false).await.unwrap();
    assert!(mock.calls().iter().any(|c| c == "get_cookies:t1"));

    // 关闭共享后：不再导出。
    set_login_sharing(&state, false).await.unwrap();
    assert!(!crate::agent_browser::settings::read_login_sharing(
        tmp.path()
    ));
    assert!(mock.calls().iter().any(|c| c == "shutdown_all"));
    let before = mock.calls().len();
    open(&state, "t1", "https://a.example", false, false)
        .await
        .unwrap();
    close(&state, "t1", false).await.unwrap();
    assert!(!mock.calls()[before..]
        .iter()
        .any(|c| c.starts_with("get_cookies")));
}

#[tokio::test]
async fn set_login_sharing_clears_sessions_and_purges_shared_profile() {
    let tmp = tempfile::tempdir().unwrap();
    let mock = Arc::new(MockBackend {
        cookie_sync: true,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(tmp.path().to_path_buf()),
    ));
    let shared = crate::agent_browser::profile::edge_profile_root_for(tmp.path(), true);
    std::fs::create_dir_all(shared.join("t1")).unwrap();
    open(&state, "t1", "https://a.example", false, false)
        .await
        .unwrap();
    set_login_sharing(&state, false).await.unwrap();
    assert!(state.read().await.session_for_thread("t1").is_none());
    assert!(!shared.exists());
    assert!(matches!(
        resolve_target(&state, "t1", None).await,
        Err(AgentBrowserError::NoTarget(_))
    ));
    set_login_sharing(&state, true).await.unwrap();
    assert!(crate::agent_browser::settings::read_login_sharing(
        tmp.path()
    ));
}

#[tokio::test]
async fn ask_mode_prompts_per_site_remembers_choice_and_limits_write_back() {
    use crate::agent_browser::settings::{self, LoginMode, SiteLoginChoice};
    use crate::agent_browser::system_edge::{EdgeAvailability, PROBE_OVERRIDE};

    let tmp = tempfile::tempdir().unwrap();
    let mock = Arc::new(MockBackend {
        cookie_sync: true,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(tmp.path().to_path_buf()),
    ));
    let shared = crate::agent_browser::profile::edge_profile_root_for(tmp.path(), true);
    std::fs::create_dir_all(shared.join("t1")).unwrap();
    set_login_mode(&state, LoginMode::Ask).await.unwrap();
    assert_eq!(settings::read_login_mode(tmp.path()), LoginMode::Ask);
    assert!(!shared.exists(), "进入询问模式要从干净的共享 profile 开始");

    // 哪个来源都没有该站点的登录态：不打扰用户。
    let quiet = open(&state, "t1", "https://www.a.example/x", false, false)
        .await
        .unwrap();
    assert_eq!(quiet.login_choice, None);

    // Edge 在运行（判断不了）：询问，且不注入任何 Cookie。
    *PROBE_OVERRIDE.lock().unwrap() = Some(EdgeAvailability::Locked);
    let asked = open(&state, "t1", "https://www.a.example/x", false, false).await;
    *PROBE_OVERRIDE.lock().unwrap() = Some(EdgeAvailability::Unavailable);
    let prompt = asked.unwrap().login_choice.expect("should ask");
    assert_eq!(prompt.site, "a.example");
    assert!(!prompt.embedded);
    assert_eq!(prompt.system_edge, EdgeAvailability::Locked);
    assert!(!mock.calls().iter().any(|c| c.starts_with("set_cookies")));

    // 选「不使用」：记住，不重新加载，之后不再询问。
    let opens_before = mock
        .calls()
        .iter()
        .filter(|c| c.starts_with("open:"))
        .count();
    let note = apply_login_choice(&state, "t1", SiteLoginChoice::None)
        .await
        .unwrap();
    assert!(note.contains("a.example"));
    assert_eq!(
        settings::site_choice(tmp.path(), "a.example"),
        Some(SiteLoginChoice::None)
    );
    assert_eq!(
        mock.calls()
            .iter()
            .filter(|c| c.starts_with("open:"))
            .count(),
        opens_before
    );
    *PROBE_OVERRIDE.lock().unwrap() = Some(EdgeAvailability::Locked);
    let again = open(&state, "t1", "https://a.example/y", false, false).await;
    *PROBE_OVERRIDE.lock().unwrap() = Some(EdgeAvailability::Unavailable);
    assert_eq!(again.unwrap().login_choice, None);

    // 只有选了内嵌浏览器的站点会回写。
    close(&state, "t1", false).await.unwrap();
    assert!(!mock.calls().iter().any(|c| c == "get_cookies:t1"));
    settings::write_site_choice(tmp.path(), "b.example", SiteLoginChoice::Embedded).unwrap();
    open(&state, "t1", "https://b.example", false, false)
        .await
        .unwrap();
    close(&state, "t1", false).await.unwrap();
    assert!(mock.calls().iter().any(|c| c == "get_cookies:t1"));
}

#[tokio::test]
async fn apply_login_choice_requires_an_open_page() {
    let (state, _) = state_with_mock();
    assert!(matches!(
        apply_login_choice(
            &state,
            "t1",
            crate::agent_browser::settings::SiteLoginChoice::None
        )
        .await,
        Err(AgentBrowserError::NoTarget(_))
    ));
}
