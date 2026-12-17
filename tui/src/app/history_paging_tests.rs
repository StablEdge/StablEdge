use std::sync::mpsc;

use super::*;
use crate::app::ThreadRef;
use crate::bridge::Fallback;
use crate::protocol::host_info::HostInfo;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn app_with(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

fn thread() -> ThreadRef {
    ThreadRef {
        id: "thread-paging".to_owned(),
        title: String::new(),
        workspace: None,
    }
}

fn user(text: &str) -> Value {
    json!({"seg_type": "user", "content": text})
}

fn answer(text: &str) -> Value {
    json!({"seg_type": "assistant_final", "content": text})
}

/// 打开一条尾页只有一问一答、更早还有 3 段的对话。
fn opened(capabilities: Value) -> App {
    let mut app = app_with(capabilities);
    let tail = json!({"segments": [user("后来"), answer("好")], "omitted": 3,
        "next_before": "r1.9.9.9", "has_more": true});
    app.open_thread(thread(), &tail);
    app
}

fn divider(app: &App) -> Option<&str> {
    match app.transcript.blocks.first() {
        Some(Block::Divider(text)) => Some(text),
        _ => None,
    }
}

#[test]
fn page_reply_is_read_and_an_empty_cursor_means_no_more() {
    let page = parse_page(&json!({"segments": [user("a"), answer("b")], "omitted": 5,
        "next_before": "l1.3"}));
    assert_eq!(
        (page.next_before.as_deref(), page.omitted, page.count),
        (Some("l1.3"), 5, 2)
    );
    let last = parse_page(&json!({"segments": [], "omitted": 0, "next_before": ""}));
    assert!(last.next_before.is_none());
    assert!(
        parse_page(&json!({})).next_before.is_none(),
        "老宿主不给游标"
    );
}

#[test]
fn reload_keeps_what_was_paged_in_up_to_the_cap() {
    let at = |loaded| Paging {
        loaded,
        ..Paging::default()
    };
    assert_eq!(at(10).reload_limit(), HISTORY_SEGMENTS);
    assert_eq!(at(300).reload_limit(), 300);
    assert_eq!(at(RELOAD_CAP + 1).reload_limit(), RELOAD_CAP);
}

#[test]
fn divider_says_what_is_going_on() {
    let mut paging = Paging {
        next_before: Some("r1.1.1.1".to_owned()),
        omitted: 3,
        ..Paging::default()
    };
    assert_eq!(paging.divider_text(true), t!("tui:chat.omitted", count = 3));
    assert_eq!(
        paging.divider_text(false),
        t!("tui:chat.omittedOldHost", count = 3),
        "宿主不认 before"
    );
    paging.loading = true;
    assert_eq!(paging.divider_text(true), t!("tui:chat.loadingOlder"));
    paging.loading = false;
    paging.failed = Some("断了".to_owned());
    assert_eq!(
        paging.divider_text(true),
        t!("tui:chat.loadOlderFailed", error = "断了")
    );
}

#[test]
fn opening_puts_the_divider_first_by_host_support() {
    let app = opened(json!([THREADS_MESSAGES_BEFORE]));
    assert_eq!(
        divider(&app),
        Some(t!("tui:chat.omitted", count = 3).as_str())
    );
    assert_eq!(app.sync.paging.loaded, 2);
    let old = opened(json!([]));
    assert_eq!(
        divider(&old),
        Some(t!("tui:chat.omittedOldHost", count = 3).as_str())
    );
}

#[test]
fn older_page_goes_in_front_and_keeps_the_view() {
    let mut app = opened(json!([THREADS_MESSAGES_BEFORE]));
    let before = app.transcript.blocks.len();
    let turn_start = app.transcript.turn_start;
    app.transcript.max_scroll = 7;
    app.transcript.scroll = 50;
    let page = json!({"segments": [user("最早"), answer("嗯")], "omitted": 0,
        "next_before": null});
    app.prepend_older(&page);
    assert!(
        matches!(app.transcript.blocks.first(), Some(Block::User(text)) if text == "最早"),
        "没有更早的了：分隔线去掉，最早的那句在最前面"
    );
    // 去掉一条分隔线、加进两块。
    let added = app.transcript.blocks.len() + 1 - before;
    assert_eq!(added, 2);
    assert_eq!(app.transcript.turn_start, turn_start - 1 + added);
    assert_eq!(app.transcript.scroll, 7, "多滚的那截收回，视野不跳");
    assert_eq!(app.sync.paging.loaded, 4);
    assert!(app.sync.paging.next_before.is_none() && !app.sync.paging.divider);
}

#[test]
fn reaching_the_top_loads_and_a_failure_can_be_retried() {
    let mut app = opened(json!([THREADS_MESSAGES_BEFORE]));
    app.transcript.max_scroll = 5;
    app.transcript.scroll = 2;
    app.older_on_scroll(Scroll::Up(1));
    assert!(app.sync.paging.failed.is_none(), "没到顶不拉");
    app.transcript.scroll = 5;
    app.older_on_scroll(Scroll::Down(1));
    assert!(app.sync.paging.failed.is_none(), "往下滚不拉");
    app.older_on_scroll(Scroll::Up(1));
    // 测试里没有桥：请求失败，分隔线说失败、可以重试。
    assert!(!app.sync.paging.loading);
    assert!(app.sync.paging.failed.is_some());
    let error = app.sync.paging.failed.clone().unwrap_or_default();
    assert_eq!(
        divider(&app),
        Some(t!("tui:chat.loadOlderFailed", error = error).as_str())
    );
    assert_eq!(
        app.sync.paging.next_before.as_deref(),
        Some("r1.9.9.9"),
        "游标留着重试"
    );
}

#[test]
fn old_host_never_sends_before() {
    let mut app = opened(json!([]));
    app.load_older();
    assert!(app.sync.paging.failed.is_none() && !app.sync.paging.loading);
}

#[test]
fn unknown_events_are_ignored() {
    let mut app = opened(json!([THREADS_MESSAGES_BEFORE]));
    let blocks = app.transcript.blocks.len();
    app.on_event("some_future_event", json!({"anything": 1}));
    app.on_event("", Value::Null);
    assert_eq!(app.transcript.blocks.len(), blocks);
    assert!(app.overlay.is_none());
}
