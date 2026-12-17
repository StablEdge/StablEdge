//! 右侧对话栏的状态：在跑 / 未读 / 删除的转换、去抖不往后推、收起时不安排重拉、Ctrl+B 开关。

use std::sync::mpsc;
use std::time::{Duration, Instant};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::layout::Size;
use serde_json::json;

use super::*;
use crate::app::ThreadRef;
use crate::bridge::Fallback;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::Mono,
    light: false,
    glyph_set: GlyphSet::Basic,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};
const WIDE: Size = Size::new(160, 40);
const NARROW: Size = Size::new(149, 40);
const ONE_MS: Duration = Duration::from_millis(1);

fn change(id: &str, kinds: &[&str]) -> Change {
    Change::parse(&json!({ "thread_id": id, "kinds": kinds }))
}

fn chat(size: Size) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.size = size;
    app
}

fn ctrl_b() -> KeyEvent {
    KeyEvent::new(KeyCode::Char('b'), KeyModifiers::CONTROL)
}

#[test]
fn visible_from_150_columns_and_only_when_on() {
    assert!(!sidebar_visible(149, true));
    assert!(sidebar_visible(150, true));
    assert!(!sidebar_visible(200, false));
}

#[test]
fn on_by_default() {
    let state = SidebarState::default();
    assert!(state.on);
    assert!(state.running.is_empty() && state.unread.is_empty());
    assert!(state.reload_due.is_none());
}

#[test]
fn turn_started_and_ended_track_running() {
    let mut state = SidebarState::default();
    state.apply_change(&change("a", &[kinds::TURN_STARTED]), None);
    assert!(state.running.contains("a"));
    state.apply_change(&change("a", &[kinds::TURN_ENDED]), None);
    assert!(!state.running.contains("a"));
    // 去抖并成一条时按「先开始后结束」算：不在跑。
    state.apply_change(
        &change("b", &[kinds::TURN_STARTED, kinds::TURN_ENDED]),
        None,
    );
    assert!(!state.running.contains("b"));
}

#[test]
fn messages_mark_other_threads_unread_only() {
    let mut state = SidebarState::default();
    state.apply_change(&change("a", &[kinds::MESSAGES]), Some("cur"));
    assert!(state.unread.contains("a"));
    // 本窗口自己这一轮在当前对话上：不算未读。
    state.apply_change(&change("cur", &[kinds::MESSAGES]), Some("cur"));
    assert!(!state.unread.contains("cur"));
    // 当前对话之前被记成未读（回声先于 `self.thread` 到）：下一条改动时去掉。
    state.unread.insert("cur".to_owned());
    state.apply_change(&change("x", &[kinds::TITLE]), Some("cur"));
    assert!(!state.unread.contains("cur"));
}

#[test]
fn deleted_drops_both_marks() {
    let mut state = SidebarState::default();
    state.apply_change(&change("a", &[kinds::TURN_STARTED, kinds::MESSAGES]), None);
    assert!(state.running.contains("a") && state.unread.contains("a"));
    let reload = state.apply_change(&change("a", &[kinds::DELETED]), None);
    assert!(!state.running.contains("a") && !state.unread.contains("a"));
    // 删除的重拉原来的 decide 已经管了，侧栏不另外安排。
    assert!(!reload);
}

#[test]
fn reload_wanted_for_activity_on_other_threads() {
    let mut state = SidebarState::default();
    for kind in [kinds::MESSAGES, kinds::CREATED, kinds::TURN_STARTED] {
        assert!(
            state.apply_change(&change("a", &[kind]), Some("cur")),
            "{kind}"
        );
        assert!(
            !state.apply_change(&change("cur", &[kind]), Some("cur")),
            "{kind}"
        );
    }
    assert!(!state.apply_change(&change("a", &[kinds::MODEL]), Some("cur")));
    assert!(!state.apply_change(&change("a", &[kinds::TURN_ENDED]), Some("cur")));
    // 没有对话 id 的改动不动状态。
    assert!(!state.apply_change(&Change::default(), Some("cur")));
}

#[test]
fn debounce_does_not_push_back() {
    let mut state = SidebarState::default();
    let start = Instant::now();
    state.schedule_reload(start, true);
    let due = state.reload_due.expect("scheduled");
    assert_eq!(due, start + SIDEBAR_RELOAD_DEBOUNCE);
    state.schedule_reload(start + Duration::from_millis(200), true);
    assert_eq!(state.reload_due, Some(due));
    assert!(!state.take_due(due - ONE_MS, true));
    assert_eq!(state.reload_wait(due - ONE_MS), Some(ONE_MS));
    assert!(state.take_due(due, true));
    assert!(state.reload_due.is_none());
    assert_eq!(state.reload_wait(due), None);
}

#[test]
fn hidden_sidebar_never_schedules_or_reloads() {
    let mut state = SidebarState::default();
    let now = Instant::now();
    state.schedule_reload(now, false);
    assert!(state.reload_due.is_none());
    // 安排之后收起了：到点只清不拉。
    state.schedule_reload(now, true);
    assert!(!state.take_due(now + SIDEBAR_RELOAD_DEBOUNCE, false));
    assert!(state.reload_due.is_none());
}

#[test]
fn collapsed_or_narrow_app_does_not_schedule() {
    let mut app = chat(WIDE);
    app.sidebar.on = false;
    app.sidebar_on_change(&change("a", &[kinds::MESSAGES]));
    assert!(app.sidebar.reload_due.is_none());
    // 状态照记，打开侧栏就能看到。
    assert!(app.sidebar.unread.contains("a"));
    let mut app = chat(NARROW);
    app.sidebar_on_change(&change("a", &[kinds::TURN_STARTED]));
    assert!(app.sidebar.reload_due.is_none());
    app.sidebar_need_list();
    assert!(app.sidebar.reload_due.is_none());
    let mut app = chat(WIDE);
    app.sidebar_on_change(&change("a", &[kinds::CREATED]));
    assert!(app.sidebar.reload_due.is_some());
}

#[test]
fn marks_follow_threads_changed_before_capability_check() {
    // 老宿主没有能力位（`sync.enabled` 为假）时原来的 decide 不跑，侧栏的在跑照记。
    let mut app = chat(WIDE);
    assert!(!app.sync.enabled);
    app.on_threads_changed(&json!({ "thread_id": "a", "kinds": [kinds::TURN_STARTED] }));
    assert!(app.sidebar.running.contains("a"));
    assert!(app.sidebar_spinning());
}

#[test]
fn ctrl_b_toggles_on_wide_screens_only() {
    let mut app = chat(WIDE);
    app.on_key(ctrl_b());
    assert!(!app.sidebar.on);
    assert!(!app.sidebar_visible());
    app.on_key(ctrl_b());
    assert!(app.sidebar.on);
    assert!(app.sidebar_visible());
    let mut app = chat(NARROW);
    app.on_key(ctrl_b());
    assert!(app.sidebar.on, "narrow screens only flash a hint");
    let (text, _) = app.flash.as_ref().expect("flash shown");
    assert_eq!(text, &crate::t!("tui:sidebar.tooNarrow"));
}

#[test]
fn opening_a_thread_clears_its_unread() {
    let mut app = chat(WIDE);
    app.sidebar.unread.insert("a".to_owned());
    let thread = ThreadRef {
        id: "a".to_owned(),
        title: "alpha".to_owned(),
        workspace: None,
    };
    app.open_thread(thread, &json!({ "segments": [] }));
    assert!(!app.sidebar.unread.contains("a"));
}

#[test]
fn spinning_only_when_visible_and_running() {
    let mut app = chat(WIDE);
    assert!(!app.sidebar_spinning());
    app.sidebar.running.insert("a".to_owned());
    assert!(app.sidebar_spinning());
    app.sidebar.on = false;
    assert!(!app.sidebar_spinning());
}

#[test]
fn clear_marks_empties_both_sets() {
    let mut state = SidebarState::default();
    state.running.insert("a".to_owned());
    state.unread.insert("b".to_owned());
    state.clear_marks();
    assert!(state.running.is_empty() && state.unread.is_empty());
}
