//! [`super::Book`] 的单测：重复触发、迟到的框选窗口调用、结果只给目标窗口取一次、超时回收。

use std::time::{Duration, Instant};

use super::*;

const SESSION: &str = "0123456789abcdef0123456789abcdef";
const OTHER_SESSION: &str = "fedcba9876543210fedcba9876543210";
const TARGET: &str = "workspace-1-2";
const PNG: &[u8] = b"png bytes";

fn monitor(x: i32, width: u32) -> Monitor {
    Monitor {
        x,
        y: 0,
        width,
        height: 1080,
        scale_factor: 1.5,
        primary: x == 0,
    }
}

/// 两块屏的会话：主屏 1920 宽，副屏在左侧（负坐标）。
fn book_with_two_screens() -> Book {
    let mut book = Book::default();
    book.begin(SESSION, TARGET, true).unwrap();
    assert!(book.attach_screens(
        SESSION,
        vec![
            Screen::new(monitor(0, 1920), vec![1, 2, 3, 4]),
            Screen::new(monitor(-1280, 1280), vec![5, 6, 7, 8]),
        ],
    ));
    book
}

#[test]
fn labels_round_trip_and_reject_lookalikes() {
    let label = overlay_label(SESSION, 1);
    assert_eq!(label, format!("screenshot-overlay-{SESSION}-1"));
    assert_eq!(parse_overlay_label(&label), Some((SESSION, 1)));
    for label in [
        "screenshot-overlay-",
        "screenshot-overlay-abc",
        "screenshot-overlay--1",
        "screenshot-overlay-abc-",
        "screenshot-overlay-abc-x",
        "screenshot-overlay-abc-+1",
        "focus-picker-abc-1",
        "main",
    ] {
        assert_eq!(parse_overlay_label(label), None, "{label}");
    }
}

#[test]
fn second_start_returns_the_running_session() {
    let mut book = book_with_two_screens();
    assert_eq!(book.begin("new", "main", false), Err(SESSION.to_owned()));
    assert_eq!(book.current_id(), Some(SESSION));
}

#[test]
fn bootstrap_and_frame_follow_the_caller_label() {
    let book = book_with_two_screens();
    let boot = book.bootstrap(&overlay_label(SESSION, 1)).unwrap();
    assert_eq!(boot.session_id, SESSION);
    assert_eq!((boot.monitor_index, boot.monitor_count), (1, 2));
    assert_eq!(boot.physical.x, -1280);
    assert_eq!(boot.physical.width, 1280);
    // 账本交出共享的 BGRA 帧，旧框选窗口出锁后再换成 RGBA。
    let frame = book.frame(&overlay_label(SESSION, 0)).expect("frame");
    assert_eq!(*frame, vec![1, 2, 3, 4]);
    assert_eq!(
        crate::screenshot::win::overlay::bgra_to_rgba(&frame),
        vec![3, 2, 1, 4]
    );
    // 别的会话、越界的屏号都认不出。
    assert!(book.bootstrap(&overlay_label(OTHER_SESSION, 0)).is_none());
    assert!(book.frame(&overlay_label(SESSION, 2)).is_none());
}

#[test]
fn native_overlay_shares_frames_and_marks_shown() {
    let mut book = book_with_two_screens();
    let frames = book.frames(SESSION).unwrap();
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[1].0.x, -1280);
    // 和账本共用同一块内存，不是副本。
    let again = book.frames(SESSION).unwrap();
    assert!(std::sync::Arc::ptr_eq(&frames[0].1, &again[0].1));
    assert_eq!(book.monitor(SESSION, 1).map(|m| m.width), Some(1280));
    assert!(book.monitor(SESSION, 2).is_none());
    assert!(book.frames(OTHER_SESSION).is_none());
    assert!(!book.mark_shown(OTHER_SESSION));
    assert!(book.mark_shown(SESSION));
    assert!(book.is_shown(SESSION));
}

#[test]
fn overlays_show_together_once_all_are_ready() {
    let mut book = book_with_two_screens();
    assert_eq!(
        book.mark_ready(&overlay_label(SESSION, 1)),
        Some(ReadyOutcome::Waiting)
    );
    assert!(!book.is_shown(SESSION));
    let outcome = book.mark_ready(&overlay_label(SESSION, 0)).unwrap();
    assert!(matches!(outcome, ReadyOutcome::AllReady { ref monitors } if monitors.len() == 2));
    assert!(book.is_shown(SESSION));
    assert_eq!(
        book.mark_ready(&overlay_label(SESSION, 0)),
        Some(ReadyOutcome::AlreadyShown)
    );
}

#[test]
fn late_overlay_calls_find_nothing_after_the_session_ends() {
    let mut book = book_with_two_screens();
    let label = overlay_label(SESSION, 0);
    let session = book.finish(SESSION).unwrap();
    assert_eq!(session.target_label, TARGET);
    assert!(session.auto_send);
    assert_eq!(
        session.labels(),
        vec![label.clone(), overlay_label(SESSION, 1)]
    );
    assert!(book.finish(SESSION).is_none());
    assert!(book.locate(&label).is_none());
    assert!(book.bootstrap(&label).is_none());
    assert!(book.frame(&label).is_none());
    assert!(book.mark_ready(&label).is_none());
    // 会话没了，迟到的取帧中结果也记不进去。
    assert!(!book.attach_screens(SESSION, Vec::new()));
    assert!(!book.set_hidden(SESSION, vec!["main".into()]));
    // 新会话照常能开。
    assert!(book.begin(OTHER_SESSION, "main", false).is_ok());
}

#[test]
fn result_is_taken_once_then_gone() {
    let mut book = Book::default();
    let now = Instant::now();
    book.store_result(SESSION, PNG.to_vec(), TARGET, now);
    assert_eq!(book.take_result(TARGET, SESSION, now), Ok(PNG.to_vec()));
    assert_eq!(book.take_result(TARGET, SESSION, now), Err(TakeError::Gone));
    assert_eq!(
        book.take_result(TARGET, "missing", now),
        Err(TakeError::Gone)
    );
}

#[test]
fn wrong_window_is_refused_without_consuming_the_result() {
    let mut book = Book::default();
    let now = Instant::now();
    book.store_result(SESSION, PNG.to_vec(), TARGET, now);
    for caller in ["main", "workspace-9-9", "plugin-window-1-2"] {
        assert_eq!(
            book.take_result(caller, SESSION, now),
            Err(TakeError::WrongWindow),
            "{caller}"
        );
        assert!(book.has_result(SESSION));
    }
    assert_eq!(book.take_result(TARGET, SESSION, now), Ok(PNG.to_vec()));
}

#[test]
fn results_expire_after_the_ttl() {
    let mut book = Book::default();
    let stored_at = Instant::now();
    book.store_result(SESSION, PNG.to_vec(), TARGET, stored_at);
    book.store_result(OTHER_SESSION, PNG.to_vec(), TARGET, stored_at + RESULT_TTL);
    let later = stored_at + RESULT_TTL + Duration::from_secs(1);
    book.expire(later);
    assert!(!book.has_result(SESSION));
    assert!(book.has_result(OTHER_SESSION));
    assert_eq!(
        book.take_result(TARGET, SESSION, later),
        Err(TakeError::Gone)
    );
    assert_eq!(
        book.take_result(TARGET, OTHER_SESSION, later),
        Ok(PNG.to_vec())
    );
}
