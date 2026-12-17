use super::*;

#[test]
fn rejects_path_like_thread_id() {
    assert!(validate_thread_id("thread-123").is_ok());
    assert!(validate_thread_id("").is_err());
    assert!(validate_thread_id("  \t").is_err());
    assert!(validate_thread_id("..").is_err());
    assert!(validate_thread_id("thread/123").is_err());
    assert!(validate_thread_id("thread\\123").is_err());
}

#[test]
fn agent_browser_tab_id_is_stable_and_label_safe() {
    assert_eq!(agent_browser_tab_id("thread-123"), "agent-thread-123");
    assert_eq!(agent_browser_tab_id("thread:123"), "agent-thread-123");
}

#[test]
fn active_browser_tab_visibility_tracking() {
    let mut state = AgentBrowserState::default();
    assert_eq!(state.active_browser_tab(), None);

    state.note_visibility("tab-a", true);
    assert_eq!(state.active_browser_tab().as_deref(), Some("tab-a"));

    // 另一个标签变可见 → 接管 active。
    state.note_visibility("tab-b", true);
    assert_eq!(state.active_browser_tab().as_deref(), Some("tab-b"));

    // 隐藏非 active 标签不影响 active。
    state.note_visibility("tab-a", false);
    assert_eq!(state.active_browser_tab().as_deref(), Some("tab-b"));

    // 隐藏 active 标签 → 清空。
    state.note_visibility("tab-b", false);
    assert_eq!(state.active_browser_tab(), None);
}

#[test]
fn clear_and_retain_active() {
    let mut state = AgentBrowserState::default();
    state.note_visibility("tab-a", true);
    state.clear_tab("other");
    assert_eq!(state.active_browser_tab().as_deref(), Some("tab-a"));
    state.clear_tab("tab-a");
    assert_eq!(state.active_browser_tab(), None);

    state.note_visibility("tab-c", true);
    state.retain_active(&["tab-x".to_string(), "tab-c".to_string()]);
    assert_eq!(state.active_browser_tab().as_deref(), Some("tab-c"));
    state.retain_active(&["tab-x".to_string()]);
    assert_eq!(state.active_browser_tab(), None);
}

#[test]
fn last_used_tab_survives_hide_and_clears_on_close_reconcile_and_switch() {
    let mut state = AgentBrowserState::default();
    assert_eq!(state.last_used_browser_tab(), None);
    state.note_visibility("tab-a", true);
    state.note_visibility("tab-a", false);
    // 隐藏只清焦点归还用的 active，最近使用保留。
    assert_eq!(state.active_browser_tab(), None);
    assert_eq!(state.last_used_browser_tab().as_deref(), Some("tab-a"));

    state.note_browser_tab_used("tab-b");
    assert_eq!(state.last_used_browser_tab().as_deref(), Some("tab-b"));
    assert_eq!(state.active_browser_tab(), None);

    state.clear_tab("tab-a");
    assert_eq!(state.last_used_browser_tab().as_deref(), Some("tab-b"));
    state.clear_tab("tab-b");
    assert_eq!(state.last_used_browser_tab(), None);

    state.note_visibility("tab-c", true);
    state.retain_active(&["tab-c".to_string()]);
    assert_eq!(state.last_used_browser_tab().as_deref(), Some("tab-c"));
    state.retain_active(&[]);
    assert_eq!(state.last_used_browser_tab(), None);

    // agent 自己的回落标签不算用户使用。
    state.note_visibility(&agent_browser_tab_id("t"), true);
    assert_eq!(state.last_used_browser_tab(), None);

    state.note_visibility("tab-d", true);
    state.clear_browser_tabs();
    assert_eq!(state.last_used_browser_tab(), None);
    assert_eq!(state.active_browser_tab(), None);
}

#[test]
fn editor_tabs_survive_demote_and_follow_reconcile() {
    let mut state = AgentBrowserState::default();
    assert!(!state.has_editor_browser_tabs());
    // 只有 agent 自己的标签不算编辑区网页标签。
    state.retain_active(&[agent_browser_tab_id("t")]);
    assert!(!state.has_editor_browser_tabs());
    state.retain_active(&["tab-a".to_string()]);
    state.note_visibility("tab-a", true);
    // 降冷只销毁 WebView（clear_tab），标签还在编辑区。
    state.clear_tab("tab-a");
    assert_eq!(state.last_used_browser_tab(), None);
    assert!(state.has_editor_browser_tabs());
    // 用户关掉标签后前端对账，编辑区不再有网页标签。
    state.retain_active(&[]);
    assert!(!state.has_editor_browser_tabs());
    state.retain_active(&["tab-b".to_string()]);
    state.clear_browser_tabs();
    assert!(!state.has_editor_browser_tabs());
}

#[test]
fn session_lifecycle() {
    let mut state = AgentBrowserState::default();
    let session = state.record_tab("thread-1", "agent-thread-1", "https://example.com");
    assert_eq!(session.tab_id(), "agent-thread-1");
    assert_eq!(session.url(), "https://example.com");
    assert!(state.session_for_thread("thread-1").is_some());
    assert!(state.remove_session("thread-1").is_some());
    assert!(state.session_for_thread("thread-1").is_none());
}

#[test]
fn multi_tab_bookkeeping() {
    let mut state = AgentBrowserState::default();
    state.record_tab("t", "tab-a", "https://a.example");
    let session = state.record_tab("t", "tab-b", "https://b.example");
    assert_eq!(session.tabs.len(), 2);
    assert_eq!(session.tab_id(), "tab-b");

    // 同一标签再次记录只更新 URL，不重复追加。
    let session = state.record_tab("t", "tab-a", "https://a2.example");
    assert_eq!(session.tabs.len(), 2);
    assert_eq!(session.url(), "https://a2.example");

    assert!(state.set_active_tab("t", "tab-b"));
    assert!(!state.set_active_tab("t", "tab-zzz"));
    assert!(!state.set_active_tab("other", "tab-a"));

    // 移除活动标签 → 活动标签落到剩余的最后一个。
    assert_eq!(state.remove_tab("t", "tab-b"), (true, false));
    assert_eq!(state.session_for_thread("t").unwrap().tab_id(), "tab-a");
    assert_eq!(state.remove_tab("t", "missing"), (false, false));
    assert_eq!(state.remove_tab("t", "tab-a"), (true, true));
    assert!(state.session_for_thread("t").is_none());
    assert_eq!(state.remove_tab("t", "tab-a"), (false, true));
}

#[test]
fn redaction_masks_secrets_per_thread_and_clears_with_session() {
    let mut state = AgentBrowserState::default();
    state.record_tab("t", "a", "https://x.example");
    state.add_redaction("t", "hunter2");
    state.add_redaction("t", "hunter2");
    state.add_redaction("t", "");
    assert_eq!(
        state.redact("t", "pw=hunter2 again hunter2".to_string()),
        "pw=*** again ***"
    );
    // 其它 thread 不受影响。
    assert_eq!(state.redact("other", "hunter2".to_string()), "hunter2");
    state.remove_session("t");
    assert_eq!(state.redact("t", "hunter2".to_string()), "hunter2");
}

#[test]
fn records_touched_hosts_deduplicated() {
    let mut state = AgentBrowserState::default();
    state.record_tab("t", "a", "https://Shop.Example.com/x");
    state.record_tab("t", "a", "https://shop.example.com/y");
    state.record_tab("t", "b", "about:blank");
    let session = state.record_tab("t", "c", "https://other.org");
    assert_eq!(session.touched_hosts, vec!["shop.example.com", "other.org"]);
}
