//! 登录态来源选择单测（假 [`SourceProbe`]）。

use super::*;
use crate::agent_browser::AgentBrowserState;
use std::collections::HashSet;

/// 假宿主：`live` 是还活着的 tab_id，`ready` 是还在的身份目录。
struct Fake {
    live: HashSet<String>,
    ready: HashSet<PathBuf>,
    default: DefaultProfile,
    switching: bool,
}

impl Fake {
    fn new(default: DefaultProfile) -> Self {
        Self {
            live: HashSet::new(),
            ready: HashSet::new(),
            default,
            switching: false,
        }
    }

    fn with_live(mut self, tab_id: &str) -> Self {
        self.live.insert(tab_id.into());
        self
    }

    fn with_ready(mut self, dir: PathBuf) -> Self {
        self.ready.insert(dir);
        self
    }
}

impl SourceProbe for Fake {
    fn tab(&self, tab_id: &str) -> ActiveTab {
        if self.switching {
            ActiveTab::ScopeSwitching
        } else if self.live.contains(tab_id) {
            ActiveTab::Live(label(tab_id))
        } else {
            ActiveTab::None
        }
    }
    fn profile_ready(&self, data_dir: &Path) -> bool {
        self.ready.contains(data_dir)
    }
    fn default_profile(&self) -> DefaultProfile {
        self.default.clone()
    }
}

fn label(tab_id: &str) -> String {
    format!("browser-tab-g1-{tab_id}")
}

fn identity_dir(id: &str) -> PathBuf {
    PathBuf::from("root").join("browser_identities").join(id)
}

fn default_dir() -> PathBuf {
    identity_dir("default")
}

fn tab_source(tab_id: &str, identity: &str) -> CookieSource {
    CookieSource::Tab {
        label: label(tab_id),
        profile: Some(identity_dir(identity)),
    }
}

/// 用户在自建身份 `work` 下开了标签 `t1`。
fn state_with_work_tab() -> AgentBrowserState {
    let mut state = AgentBrowserState::default();
    state.note_browser_tab_profile("t1", identity_dir("work"));
    state.note_visibility("t1", true);
    state
}

#[test]
fn live_active_tab_wins_regardless_of_identity() {
    let state = state_with_work_tab();
    let probe = Fake::new(DefaultProfile::MigrationPending).with_live("t1");
    assert_eq!(
        select_source(&state.cookie_source_hints(), &probe),
        tab_source("t1", "work")
    );
}

#[test]
fn hidden_tab_is_still_read_from_the_tab_or_its_identity() {
    let mut state = state_with_work_tab();
    state.note_visibility("t1", false);
    assert_eq!(state.active_browser_tab(), None);
    assert_eq!(state.last_used_browser_tab().as_deref(), Some("t1"));

    // WebView 还活着（隐藏只是 hide）：从标签读。
    let live = Fake::new(DefaultProfile::Ready(default_dir())).with_live("t1");
    assert_eq!(
        select_source(&state.cookie_source_hints(), &live),
        tab_source("t1", "work")
    );
    // WebView 被回收：按它的身份目录读，而不是 default。
    let gone = Fake::new(DefaultProfile::Ready(default_dir())).with_ready(identity_dir("work"));
    assert_eq!(
        select_source(&state.cookie_source_hints(), &gone),
        CookieSource::Profile {
            data_dir: identity_dir("work")
        }
    );
}

#[test]
fn overlay_suspend_and_resume_do_not_change_source() {
    let mut state = state_with_work_tab();
    let probe = Fake::new(DefaultProfile::Ready(default_dir())).with_live("t1");
    let before = select_source(&state.cookie_source_hints(), &probe);
    // 浮层挂起：前端 setVisible(false)；读取发生在挂起期间。
    state.note_visibility("t1", false);
    let during = select_source(&state.cookie_source_hints(), &probe);
    // 浮层关闭：setVisible(true) 恢复。
    state.note_visibility("t1", true);
    let after = select_source(&state.cookie_source_hints(), &probe);
    assert_eq!(before, tab_source("t1", "work"));
    assert_eq!(during, before);
    assert_eq!(after, before);
}

#[test]
fn closed_tab_falls_back_to_its_identity_profile() {
    let mut state = state_with_work_tab();
    state.clear_tab("t1");
    assert_eq!(state.last_used_browser_tab(), None);
    assert_eq!(
        state.last_used_browser_profile(),
        Some(identity_dir("work"))
    );
    let probe = Fake::new(DefaultProfile::Ready(default_dir())).with_ready(identity_dir("work"));
    assert_eq!(
        select_source(&state.cookie_source_hints(), &probe),
        CookieSource::Profile {
            data_dir: identity_dir("work")
        }
    );
    // 身份目录也没了（身份被删）：最后才读 default。
    let none = Fake::new(DefaultProfile::Ready(default_dir()));
    assert_eq!(
        select_source(&state.cookie_source_hints(), &none),
        CookieSource::Profile {
            data_dir: default_dir()
        }
    );
}

#[test]
fn reconcile_drops_missing_tab_but_keeps_identity() {
    let mut state = state_with_work_tab();
    state.retain_active(&["other".to_string()]);
    assert_eq!(state.last_used_browser_tab(), None);
    assert_eq!(
        state.last_used_browser_profile(),
        Some(identity_dir("work"))
    );
}

#[test]
fn account_switch_clears_last_used_record() {
    let mut state = state_with_work_tab();
    state.clear_browser_tabs();
    assert_eq!(state.last_used_browser_tab(), None);
    assert_eq!(state.last_used_browser_profile(), None);
    assert_eq!(state.cookie_source_hints(), SourceHints::default());
    let probe = Fake::new(DefaultProfile::Ready(default_dir())).with_ready(identity_dir("work"));
    assert_eq!(
        select_source(&state.cookie_source_hints(), &probe),
        CookieSource::Profile {
            data_dir: default_dir()
        }
    );
}

#[test]
fn no_tab_uses_default_identity_profile() {
    let probe = Fake::new(DefaultProfile::Ready(default_dir()));
    assert_eq!(
        select_source(&SourceHints::default(), &probe),
        CookieSource::Profile {
            data_dir: default_dir()
        }
    );
}

#[test]
fn undecided_migration_never_falls_back_and_explains() {
    let probe = Fake::new(DefaultProfile::MigrationPending);
    let source = select_source(&SourceHints::default(), &probe);
    assert!(matches!(
        source,
        CookieSource::Unavailable {
            code: notes::CODE_PROFILE_MIGRATION_PENDING,
            ..
        }
    ));
    let note = source.note().unwrap();
    assert!(note.contains(notes::CODE_PROFILE_MIGRATION_PENDING));
    assert!(!note.contains("browser_identities"));
}

#[test]
fn scope_switching_and_failures_are_unavailable() {
    let state = state_with_work_tab();
    let mut switching = Fake::new(DefaultProfile::Ready(default_dir()));
    switching.switching = true;
    assert!(matches!(
        select_source(&state.cookie_source_hints(), &switching),
        CookieSource::Unavailable {
            code: notes::CODE_SCOPE_SWITCHING,
            ..
        }
    ));
    let failed = Fake::new(DefaultProfile::Failed);
    assert!(select_source(&SourceHints::default(), &failed)
        .note()
        .is_some());
}

fn sample() -> CookieRecord {
    CookieRecord {
        name: "sid".into(),
        value: "v".into(),
        domain: ".a.example".into(),
        path: "/".into(),
        expires: None,
        http_only: true,
        secure: true,
        same_site: None,
        partition_key: Some(serde_json::json!({"topLevelSite": "https://a.example"})),
    }
}

#[test]
fn tab_read_failure_falls_back_to_identity_profile() {
    let outcome = read_with_fallback(tab_source("t1", "work"), |src| match src {
        CookieSource::Tab { .. } => Err(AgentBrowserError::Timeout(15)),
        CookieSource::Profile { .. } => Ok(vec![sample()]),
        CookieSource::Unavailable { .. } => unreachable!(),
    });
    assert_eq!(outcome.note, None);
    assert_eq!(
        outcome.used,
        Some(CookieSource::Profile {
            data_dir: identity_dir("work")
        })
    );
    // 回退路径同样经 getAllCookies，分区键保留。
    assert!(outcome.records[0].partition_key.is_some());
}

#[test]
fn zero_cookies_has_no_note_but_failure_does() {
    let empty = read_with_fallback(tab_source("t1", "work"), |_| Ok(Vec::new()));
    assert!(empty.records.is_empty());
    assert_eq!(empty.note, None);
    assert!(empty.used.is_some());

    let failed = read_with_fallback(tab_source("t1", "work"), |_| {
        Err(AgentBrowserError::WebviewNotReady("gone".into()))
    });
    let note = failed.note.expect("failure must be explained");
    assert!(note.contains(notes::CODE_SOURCE_FAILED));
    assert_eq!(failed.used, None);

    let unavailable = read_with_fallback(
        CookieSource::unavailable(notes::CODE_SCOPE_SWITCHING, notes::NOTE_SCOPE_SWITCHING),
        |_| unreachable!(),
    );
    assert!(unavailable
        .note
        .unwrap()
        .contains(notes::CODE_SCOPE_SWITCHING));
}

/// 全局来源记录（LAST_SOURCE）只在本测试里读写，避免并行测试互扰。
#[test]
fn remembers_last_source_per_thread_and_account_rebind_forgets_everything() {
    let tab = tab_source("x", "default");
    assert_eq!(recall("source-test-thread"), None);
    remember("source-test-thread", &tab);
    assert_eq!(recall("source-test-thread"), Some(tab.clone()));
    remember(
        "source-test-thread",
        &CookieSource::unavailable(notes::CODE_SOURCE_FAILED, notes::NOTE_SOURCE_FAILED),
    );
    assert_eq!(recall("source-test-thread"), Some(tab));

    // 切换账号：user_root 改绑到新账号，标签记录与来源记录全部清空。
    let mut state = state_with_work_tab().with_user_root(PathBuf::from("old-account"));
    state.rebind_account(PathBuf::from("new-account"));
    assert_eq!(state.user_root(), Some(Path::new("new-account")));
    assert_eq!(state.last_used_browser_tab(), None);
    assert_eq!(state.last_used_browser_profile(), None);
    assert_eq!(recall("source-test-thread"), None);
}
