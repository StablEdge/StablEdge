//! 租约簿记单测：开始、步骤、停止、接手、结束，以及新一轮解除。

use super::*;

const TAB: &str = "b1";
const THREAD: &str = "t1";
const URL_A: &str = "https://a.example/";
const URL_B: &str = "https://b.example/";

fn code_of(err: AgentBrowserError) -> String {
    match err {
        AgentBrowserError::Validation(m) => m.split(':').next().unwrap_or_default().to_string(),
        other => panic!("unexpected error {other:?}"),
    }
}

#[test]
fn first_step_starts_then_steps() {
    let mut book = ActingBook::default();
    let events = book.step(TAB, THREAD, "click");
    assert_eq!(
        events,
        vec![
            ActingEvent::Started {
                tab_id: TAB.into(),
                thread_id: THREAD.into()
            },
            ActingEvent::Step {
                tab_id: TAB.into(),
                thread_id: THREAD.into(),
                step: "click"
            },
        ]
    );
    let events = book.step(TAB, THREAD, "type");
    assert_eq!(
        events,
        vec![ActingEvent::Step {
            tab_id: TAB.into(),
            thread_id: THREAD.into(),
            step: "type"
        }]
    );
    assert_eq!(book.acting_tabs(), vec![TAB.to_string()]);
}

#[test]
fn stop_locks_until_next_turn() {
    let mut book = ActingBook::default();
    book.step(TAB, THREAD, "click");
    assert_eq!(
        book.stop(TAB),
        vec![ActingEvent::Ended {
            tab_id: TAB.into(),
            thread_id: THREAD.into(),
            reason: EndReason::Stopped
        }]
    );
    // 重复停止不重复发事件。
    assert!(book.stop(TAB).is_empty());
    assert_eq!(
        code_of(book.check_before_write(TAB, URL_A).unwrap_err()),
        AGENT_STOPPED_BY_USER
    );
    // 本轮结束不解除锁，也不再发 ended。
    assert!(book.end_turn(THREAD, EndReason::Done).is_empty());
    assert!(book.check_before_write(TAB, URL_A).is_err());
    book.start_turn(THREAD);
    assert!(book.check_before_write(TAB, URL_A).is_ok());
    assert!(book.acting_tabs().is_empty());
}

#[test]
fn took_over_locks_and_reports_code() {
    let mut book = ActingBook::default();
    book.step(TAB, THREAD, "type");
    let ended = book.took_over(TAB);
    assert!(matches!(
        ended.as_slice(),
        [ActingEvent::Ended {
            reason: EndReason::TookOver,
            ..
        }]
    ));
    assert_eq!(
        code_of(book.check_before_write(TAB, URL_A).unwrap_err()),
        USER_TOOK_OVER
    );
    // 已停止 / 接手后用户再点不重复发事件。
    assert!(book.took_over(TAB).is_empty());
    book.start_turn(THREAD);
    assert!(book.check_before_write(TAB, URL_A).is_ok());
}

/// 端到端（纯逻辑）：页面内真实点击经钩子判定为接手 → 簿记锁定 → 下一步写返回 USER_TOOK_OVER；
/// 切标签的点击（落点不在页面容器内）不触发接手，下一步照常可写。
#[test]
fn page_click_takeover_blocks_next_write() {
    use crate::agent_browser::user_tab::input_watch::{is_takeover, owner_of, InputKind};
    const CONTAINER: isize = 100;
    const TAB_STRIP: isize = 7;
    let targets = vec![(TAB.to_string(), CONTAINER)];
    let contains = |container: isize, hwnd: isize| container == hwnd;
    let mut book = ActingBook::default();
    book.step(TAB, THREAD, "click");
    book.note_url(TAB, URL_A);

    let strip_owner = owner_of(TAB_STRIP, &targets, contains);
    assert!(!is_takeover(
        InputKind::PointerDown,
        false,
        strip_owner.is_some()
    ));
    assert!(book.check_before_write(TAB, URL_A).is_ok());

    let page_owner = owner_of(CONTAINER, &targets, contains);
    assert!(is_takeover(
        InputKind::PointerDown,
        false,
        page_owner.is_some()
    ));
    let page_owner = page_owner.expect("page belongs to tab");
    assert!(!book.took_over(&page_owner).is_empty());
    assert_eq!(
        code_of(book.check_before_write(TAB, URL_A).unwrap_err()),
        USER_TOOK_OVER
    );
}

#[test]
fn took_over_without_lease_is_noop() {
    let mut book = ActingBook::default();
    assert!(book.took_over(TAB).is_empty());
    assert!(book.check_before_write(TAB, URL_A).is_ok());
}

#[test]
fn page_changed_when_url_differs_then_clears_after_reread() {
    let mut book = ActingBook::default();
    book.step(TAB, THREAD, "click");
    book.note_url(TAB, URL_A);
    assert!(book.check_before_write(TAB, URL_A).is_ok());
    assert_eq!(
        code_of(book.check_before_write(TAB, URL_B).unwrap_err()),
        PAGE_CHANGED
    );
    // 已知 URL 已更新；读过后再写放行。
    book.note_read(TAB, URL_B);
    assert!(book.check_before_write(TAB, URL_B).is_ok());
}

#[test]
fn stop_wins_over_page_changed() {
    let mut book = ActingBook::default();
    book.step(TAB, THREAD, "click");
    book.note_url(TAB, URL_A);
    book.stop(TAB);
    assert_eq!(
        code_of(book.check_before_write(TAB, URL_B).unwrap_err()),
        AGENT_STOPPED_BY_USER
    );
}

#[test]
fn end_turn_reports_done_or_error_and_covers_subagents() {
    let mut book = ActingBook::default();
    book.step(TAB, THREAD, "click");
    book.step("b2", "subagent-instance-x", "js");
    book.step("b3", "other-thread", "js");
    let mut ended = book.end_turn(THREAD, EndReason::Error);
    ended.sort_by(|a, b| format!("{a:?}").cmp(&format!("{b:?}")));
    assert_eq!(ended.len(), 2);
    assert!(ended.iter().all(|e| matches!(
        e,
        ActingEvent::Ended {
            reason: EndReason::Error,
            ..
        }
    )));
    assert_eq!(book.acting_tabs(), vec!["b3".to_string()]);
}

#[test]
fn end_reason_wire_values() {
    let wires: Vec<_> = [
        EndReason::Done,
        EndReason::Error,
        EndReason::Stopped,
        EndReason::TookOver,
    ]
    .into_iter()
    .map(EndReason::wire)
    .collect();
    assert_eq!(wires, ["done", "error", "stopped", "took_over"]);
}
