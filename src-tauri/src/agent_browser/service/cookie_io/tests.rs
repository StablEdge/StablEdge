//! 登录态共享单测（mock backend）：询问卡按目标 URL 记站点、注入摘要并入 notice。

use super::{
    merge_notice, put_pending_choice, source_name, take_pending_choice, unsupported_backend_note,
};
use crate::agent_browser::backend::mock::MockBackend;
use crate::agent_browser::cookies::notes;
use crate::agent_browser::cookies::CookieSource;
use crate::agent_browser::service::{apply_login_choice, open, set_login_mode, SharedState};
use crate::agent_browser::settings::{self, LoginMode, SiteLoginChoice};
use crate::agent_browser::AgentBrowserState;
use std::sync::Arc;
use tokio::sync::RwLock;

fn sync_state(root: &std::path::Path) -> (SharedState, Arc<MockBackend>) {
    let mock = Arc::new(MockBackend {
        cookie_sync: true,
        ..MockBackend::default()
    });
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(root.to_path_buf()),
    ));
    (state, mock)
}

#[test]
fn login_note_is_appended_to_backend_notice() {
    assert_eq!(merge_notice(None, None), None);
    assert_eq!(merge_notice(Some("a".into()), None).as_deref(), Some("a"));
    assert_eq!(merge_notice(None, Some("b".into())).as_deref(), Some("b"));
    assert_eq!(
        merge_notice(Some("a".into()), Some("b".into())).as_deref(),
        Some("a\nb")
    );
}

#[test]
fn pending_choice_url_is_taken_once() {
    put_pending_choice("pending-test", "https://a.example/x");
    put_pending_choice("pending-test", "https://b.example/y");
    assert_eq!(
        take_pending_choice("pending-test").as_deref(),
        Some("https://b.example/y")
    );
    assert_eq!(take_pending_choice("pending-test"), None);
}

#[tokio::test]
async fn login_choice_remembers_prompted_site_not_active_tab() {
    let tmp = tempfile::tempdir().unwrap();
    let (state, _mock) = sync_state(tmp.path());
    set_login_mode(&state, LoginMode::Ask).await.unwrap();

    // 弹卡时记下的是 a.example（不动全局 PROBE_OVERRIDE，避免与并行的 ask 测试互扰）；
    // 用户作答前 agent 又在新标签打开了 b.example，活动标签变了。
    open(&state, "ask-site-thread", "https://b.example/", true, false)
        .await
        .unwrap();
    put_pending_choice("ask-site-thread", "https://www.a.example/x");
    let note = apply_login_choice(&state, "ask-site-thread", SiteLoginChoice::None)
        .await
        .unwrap();
    assert!(note.contains("a.example"), "{note}");
    assert_eq!(
        settings::site_choice(tmp.path(), "a.example"),
        Some(SiteLoginChoice::None)
    );
    assert_eq!(settings::site_choice(tmp.path(), "b.example"), None);
}

fn identity(id: &str) -> std::path::PathBuf {
    std::path::PathBuf::from("root")
        .join("browser_identities")
        .join(id)
}

#[test]
fn unsupported_backend_note_only_for_non_default_identity() {
    let work = identity("work");
    let default = identity("default");
    let note = unsupported_backend_note(LoginMode::Auto, Some(&work)).expect("note");
    assert!(note.contains(notes::CODE_IDENTITY_NOT_SHARED));
    assert!(
        !note.contains("work"),
        "note must not leak identity or path"
    );
    assert!(unsupported_backend_note(LoginMode::Ask, Some(&work)).is_some());
    assert_eq!(
        unsupported_backend_note(LoginMode::Auto, Some(&default)),
        None
    );
    assert_eq!(unsupported_backend_note(LoginMode::Auto, None), None);
    assert_eq!(unsupported_backend_note(LoginMode::Off, Some(&work)), None);
}

#[tokio::test]
async fn webview2_fallback_explains_only_when_identity_is_not_default() {
    // MockBackend 默认 cookie_sync=false，等同回落的内嵌 WebView2 后端。
    let tmp = tempfile::tempdir().unwrap();
    let mock = Arc::new(MockBackend::default());
    let state: SharedState = Arc::new(RwLock::new(
        AgentBrowserState::with_backend(mock.clone()).with_user_root(tmp.path().to_path_buf()),
    ));
    {
        let mut guard = state.write().await;
        guard.note_browser_tab_profile("user-tab", identity("default"));
        guard.note_visibility("user-tab", true);
    }
    let quiet = open(&state, "wv-thread", "https://a.example/", false, false)
        .await
        .unwrap();
    assert_eq!(quiet.notice, None);

    {
        let mut guard = state.write().await;
        guard.note_browser_tab_profile("work-tab", identity("work"));
        guard.note_visibility("work-tab", true);
    }
    let explained = open(&state, "wv-thread", "https://a.example/", false, false)
        .await
        .unwrap();
    assert!(explained
        .notice
        .expect("non-default identity must be explained")
        .contains(notes::CODE_IDENTITY_NOT_SHARED));

    set_login_mode(&state, LoginMode::Off).await.unwrap();
    let off = open(&state, "wv-thread", "https://a.example/", false, false)
        .await
        .unwrap();
    assert_eq!(off.notice, None);
    assert!(!mock.calls().iter().any(|c| c.starts_with("set_cookies")));
}

fn sample_cookie() -> crate::agent_browser::cookies::CookieRecord {
    crate::agent_browser::cookies::CookieRecord {
        name: "sid".into(),
        value: "v".into(),
        domain: ".a.example".into(),
        path: "/".into(),
        expires: None,
        http_only: true,
        secure: true,
        same_site: None,
        partition_key: None,
    }
}

fn count(mock: &MockBackend, prefix: &str) -> usize {
    mock.calls()
        .iter()
        .filter(|c| c.starts_with(prefix))
        .count()
}

#[tokio::test]
async fn escalation_restart_reinjects_cookies_and_reloads() {
    let tmp = tempfile::tempdir().unwrap();
    let (state, mock) = sync_state(tmp.path());
    let thread = "escalate-thread";
    super::TEST_EMBEDDED
        .lock()
        .unwrap()
        .insert(thread.into(), vec![sample_cookie()]);
    open(&state, thread, "https://a.example/", false, false)
        .await
        .unwrap();
    assert_eq!(count(&mock, "set_cookies"), 1);

    // 反爬升级：后端重启进程，新进程里没有会话 Cookie → 再注入一次并在新标签重新打开。
    *mock.restart_on_next_open.lock().unwrap() = true;
    let opened = open(&state, thread, "https://a.example/", false, false)
        .await
        .unwrap();
    super::TEST_EMBEDDED.lock().unwrap().remove(thread);
    assert_eq!(count(&mock, "set_cookies"), 3);
    let reload = format!(
        "open:{thread}:https://a.example/:Some(\"{}\")",
        opened.tab_id
    );
    assert!(mock.calls().contains(&reload), "{:?}", mock.calls());
    assert_eq!(
        state
            .read()
            .await
            .session_for_thread(thread)
            .unwrap()
            .tabs
            .len(),
        1
    );
}

#[tokio::test]
async fn unavailable_source_yields_note_without_injection_or_secrets() {
    // 单测里没有宿主 AppHandle：来源解析失败，按「不回退」处理——不注入、只给提示。
    let tmp = tempfile::tempdir().unwrap();
    let (state, mock) = sync_state(tmp.path());
    let opened = open(&state, "auto-thread", "https://a.example/", false, false)
        .await
        .unwrap();
    assert!(!mock.calls().iter().any(|c| c.starts_with("set_cookies")));
    let notice = opened.notice.expect("source failure should be explained");
    assert!(notice.starts_with('['), "notice carries a code: {notice}");
    assert!(!notice.contains(&tmp.path().display().to_string()));
}

#[tokio::test]
async fn zero_import_explains_read_failure() {
    // 单测里没有宿主 AppHandle：默认 Profile 拿不到，按读取失败说明。
    let tmp = tempfile::tempdir().unwrap();
    let (state, _mock) = sync_state(tmp.path());
    let opened = open(&state, "zero-fail", "https://a.example/", false, false)
        .await
        .unwrap();
    let notice = opened.notice.expect("read failure should be explained");
    assert!(notice.contains(notes::CODE_SOURCE_FAILED), "{notice}");
    assert!(notice.contains(notes::LOCAL_STORAGE_TAIL), "{notice}");
}

#[tokio::test]
async fn zero_import_explains_login_mode_off() {
    let tmp = tempfile::tempdir().unwrap();
    let (state, mock) = sync_state(tmp.path());
    set_login_mode(&state, LoginMode::Off).await.unwrap();
    let opened = open(&state, "zero-off", "https://a.example/", false, false)
        .await
        .unwrap();
    let notice = opened.notice.expect("off mode should be explained");
    assert!(notice.contains(notes::REASON_MODE_OFF), "{notice}");
    assert!(notice.contains(notes::LOCAL_STORAGE_TAIL), "{notice}");
    assert_eq!(count(&mock, "set_cookies"), 0);
}

#[tokio::test]
async fn zero_import_explains_site_declined_in_ask_mode() {
    let tmp = tempfile::tempdir().unwrap();
    let (state, mock) = sync_state(tmp.path());
    set_login_mode(&state, LoginMode::Ask).await.unwrap();
    settings::write_site_choice(tmp.path(), "a.example", SiteLoginChoice::None).unwrap();
    let opened = open(
        &state,
        "zero-declined",
        "https://www.a.example/x",
        false,
        false,
    )
    .await
    .unwrap();
    assert_eq!(opened.login_choice, None);
    let notice = opened.notice.expect("declined site should be explained");
    assert!(notice.contains("a.example 已设为不共享登录态"), "{notice}");
    assert!(notice.contains(notes::LOCAL_STORAGE_TAIL), "{notice}");
    assert_eq!(count(&mock, "set_cookies"), 0);
}

#[test]
fn zero_import_names_source_identity_without_paths() {
    let named = |id: &str| (id == "work").then(|| "工作".to_string());
    let tab = CookieSource::Tab {
        label: "browser-tab-1-t1".into(),
        profile: Some(identity("default")),
    };
    let from_tab = source_name(Some(&tab), named);
    assert_eq!(from_tab, "内置浏览器的网页标签（身份：默认）");
    let work = CookieSource::Profile {
        data_dir: identity("work"),
    };
    let from_work = source_name(Some(&work), named);
    assert_eq!(from_work, "内置浏览器（身份：工作）");
    let unknown = CookieSource::Profile {
        data_dir: identity("other"),
    };
    assert_eq!(
        source_name(Some(&unknown), named),
        "内置浏览器（身份：自建身份）"
    );
    let note = notes::not_imported(&notes::reason_none_read(&from_work));
    assert!(note.contains("读到 0 条"), "{note}");
    assert!(!note.contains("browser_identities") && !note.contains("browser-tab"));
}
