//! 手机终端（§6.24）：参数与归属、分页、输入上限、订阅替换 / 到期 / 断开、积压跳跃，以及输入不外泄。
use std::time::{Duration, Instant};

use serde_json::json;

use super::super::terminal_watch::{plan_from, Subs, BACKLOG_JUMP, FRAME_DATA_MAX, WATCH_TTL};
use super::*;
use crate::terminal::{TerminalKind, TerminalShellKind};

/// 回执、错误里都不能出现这个串。
const CANARY: &str = "CANARY-terminal-input-5d1e";

fn session(shell_id: &str, thread_id: Option<&str>) -> TerminalSessionInfo {
    TerminalSessionInfo {
        shell_id: shell_id.into(),
        owner: TerminalOwner::Agent,
        thread_id: thread_id.map(str::to_owned),
        kind: TerminalKind::Local,
        shell: TerminalShellKind::PowerShell,
        status: TerminalStatus::Running,
        command: String::new(),
        cwd: String::new(),
        created_at_ms: 0,
        exit_code: None,
        process_id: None,
        log_path: String::new(),
    }
}

fn target(conversation_id: &str, terminal_id: &str) -> Target {
    Target {
        conversation_id: conversation_id.into(),
        terminal_id: terminal_id.into(),
    }
}

#[test]
fn target_needs_both_ids_as_strings() {
    let parsed = Target::parse(&json!({"conversation_id": "t1", "terminal_id": "s1"}));
    assert_eq!(parsed.expect("target"), target("t1", "s1"));
    for body in [
        json!({}),
        json!({"conversation_id": "t1"}),
        json!({"conversation_id": "t1", "terminal_id": 7}),
        json!({"conversation_id": " ", "terminal_id": "s1"}),
    ] {
        assert_eq!(Target::parse(&body).unwrap_err().code, code::BAD_REQUEST);
    }
}

#[test]
fn only_the_conversations_own_agent_terminal_is_reachable() {
    let sessions = [
        session("s1", Some("t1")),
        session("s2", Some("t2")),
        session("s3", None),
    ];
    assert!(owned(&sessions, &target("t1", "s1")).is_some());
    // 别的对话的终端、用户自己开的终端、不存在的终端都不认。
    assert!(owned(&sessions, &target("t1", "s2")).is_none());
    assert!(owned(&sessions, &target("t1", "s3")).is_none());
    assert!(owned(&sessions, &target("t1", "gone")).is_none());
}

#[test]
fn cursor_and_max_bytes_are_checked_and_clamped() {
    assert_eq!(optional_cursor(&json!({})).expect("none"), None);
    assert_eq!(
        optional_cursor(&json!({"from_cursor": null})).expect("null"),
        None
    );
    assert_eq!(
        optional_cursor(&json!({"from_cursor": 12})).expect("12"),
        Some(12)
    );
    for bad in [json!({"from_cursor": -1}), json!({"from_cursor": "12"})] {
        assert_eq!(optional_cursor(&bad).unwrap_err().code, code::BAD_REQUEST);
    }
    assert_eq!(max_bytes(&json!({})), READ_MAX_BYTES);
    assert_eq!(max_bytes(&json!({"max_bytes": 0})), READ_MAX_BYTES);
    assert_eq!(max_bytes(&json!({"max_bytes": 100})), 100);
    assert_eq!(max_bytes(&json!({"max_bytes": 1_000_000})), READ_MAX_BYTES);
}

#[test]
fn pages_report_start_cursor_and_more() {
    let data = vec![b'x'; 100];
    // 数据从 400 起到 500，此刻总游标 500：一页取 40 字节，后面还有。
    let page = cut(&data, 500, 40, 500);
    assert_eq!((page.start, page.cursor, page.bytes.len()), (400, 440, 40));
    assert!(page.more);
    // 取得下全部：读完了。
    let page = cut(&data, 500, 4096, 500);
    assert_eq!((page.start, page.cursor), (400, 500));
    assert!(!page.more);
    // 读的同时又有新输出：仍要接着读。
    assert!(cut(&data, 500, 4096, 520).more);
}

#[test]
fn input_limits_and_no_echo_of_the_input() {
    assert_eq!(
        check_input(&json!({"input": "yes\r"})).expect("ok"),
        "yes\r"
    );
    for bad in [json!({}), json!({"input": ""}), json!({"input": 3})] {
        assert_eq!(check_input(&bad).unwrap_err().code, code::BAD_REQUEST);
    }
    let exact = "a".repeat(4096);
    assert!(check_input(&json!({ "input": exact })).is_ok());
    let long = format!("{CANARY}{}", "a".repeat(4096));
    let fail = check_input(&json!({ "input": long })).unwrap_err();
    assert_eq!(fail.code, wire::TOO_LARGE);
    let text = format!("{} {} {}", fail.code, fail.message, fail.extra);
    assert!(!text.contains(CANARY));
}

#[test]
fn status_goes_out_in_snake_case() {
    assert_eq!(status_value(TerminalStatus::Running), json!("running"));
    assert_eq!(status_value(TerminalStatus::Killed), json!("killed"));
}

#[test]
fn a_new_watch_replaces_the_old_one() {
    let now = Instant::now();
    let mut subs = Subs::default();
    subs.replace("d1", 1, 10, now);
    assert!(subs.alive("d1", 1, Some(10), now));
    subs.replace("d1", 2, 10, now);
    assert!(!subs.alive("d1", 1, Some(10), now));
    assert!(subs.alive("d1", 2, Some(10), now));
    // 旧代号结束不清掉新订阅。
    subs.finish("d1", 1);
    assert!(subs.alive("d1", 2, Some(10), now));
    subs.stop("d1");
    assert!(!subs.alive("d1", 2, Some(10), now));
}

#[test]
fn watch_ends_on_ttl_and_on_disconnect_or_reconnect() {
    let now = Instant::now();
    let mut subs = Subs::default();
    subs.replace("d1", 1, 10, now);
    assert!(subs.alive("d1", 1, Some(10), now + WATCH_TTL - Duration::from_secs(1)));
    assert!(!subs.alive("d1", 1, Some(10), now + WATCH_TTL));
    subs.replace("d1", 2, 10, now);
    assert!(!subs.alive("d1", 2, None, now), "disconnected");
    subs.replace("d1", 3, 10, now);
    assert!(
        !subs.alive("d1", 3, Some(11), now),
        "reconnected on another link"
    );
    // 不活了的订阅已清掉。
    assert!(!subs.alive("d1", 3, Some(10), now));
}

#[test]
fn backlog_over_64k_jumps_to_the_latest_16k() {
    assert_eq!(plan_from(100, 100 + BACKLOG_JUMP), (100, false));
    let end = 100 + BACKLOG_JUMP + 1;
    assert_eq!(plan_from(100, end), (end - FRAME_DATA_MAX as u64, true));
    assert_eq!(plan_from(500, 400), (500, false));
}

#[test]
fn terminal_frames_are_taken_on_the_host() {
    for kind in KINDS {
        assert!(handles(kind));
    }
    assert!(!handles(types::TERMINAL_OUTPUT));
    assert!(!handles(types::TODO_LIST));
}
