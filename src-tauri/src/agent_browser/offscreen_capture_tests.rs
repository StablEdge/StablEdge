use super::*;
use tauri::{PhysicalSize, Size};

fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
    Rect {
        position: Position::Physical(PhysicalPosition::new(x, y)),
        size: Size::Physical(PhysicalSize::new(w, h)),
    }
}

fn physical(r: Rect) -> (i32, i32, Size) {
    match r.position {
        Position::Physical(p) => (p.x, p.y, r.size),
        other => panic!("expected physical position, got {other:?}"),
    }
}

#[test]
fn offscreen_rect_moves_whole_view_above_and_left_of_client_area() {
    let (x, y, size) = physical(offscreen_rect(rect(300, 120, 800, 600), 800, 600));
    assert_eq!(x, -(800 + OFFSCREEN_MARGIN_PX));
    assert_eq!(y, -(600 + OFFSCREEN_MARGIN_PX));
    // 右下角也在客户区左上角之外，再留出边距：整块看不到。
    assert!(x + 800 <= -OFFSCREEN_MARGIN_PX && y + 600 <= -OFFSCREEN_MARGIN_PX);
    assert_eq!(size, Size::Physical(PhysicalSize::new(800, 600)));
}

#[test]
fn offscreen_rect_handles_huge_sizes_without_overflow() {
    let (x, y, _) = physical(offscreen_rect(rect(0, 0, 1, 1), u32::MAX, u32::MAX));
    assert!(x < 0 && y < 0);
}

#[test]
fn restore_plan_without_requests_returns_to_original_and_stays_hidden() {
    let original = rect(10, 20, 640, 480);
    let plan = restore_plan(original, &Deferred::default());
    assert_eq!(physical(plan.bounds), physical(original));
    assert!(!plan.visible);
}

#[test]
fn restore_plan_applies_last_deferred_requests() {
    let original = rect(10, 20, 640, 480);
    let moved = rect(50, 60, 700, 500);
    let plan = restore_plan(
        original,
        &Deferred {
            bounds: Some(moved),
            visible: Some(true),
        },
    );
    assert_eq!(physical(plan.bounds), physical(moved));
    assert!(plan.visible);
}

#[test]
fn requests_are_deferred_only_while_capture_is_registered() {
    let label = "offscreen-test-defer";
    assert!(!defer_bounds(label, rect(1, 2, 3, 4)));
    assert!(!defer_visible(label, true));
    begin(label).unwrap();
    assert!(defer_bounds(label, rect(1, 2, 3, 4)));
    assert!(defer_bounds(label, rect(5, 6, 7, 8)));
    assert!(defer_visible(label, true));
    assert!(defer_visible(label, false));
    let mut seen = None;
    finish(label, rect(0, 0, 9, 9), |plan| seen = Some(plan));
    let plan = seen.expect("restore must run");
    assert_eq!(physical(plan.bounds), physical(rect(5, 6, 7, 8)));
    assert!(!plan.visible, "last visibility request wins");
    assert!(
        !defer_bounds(label, rect(1, 2, 3, 4)),
        "registration cleared"
    );
}

#[test]
fn reopening_tab_during_capture_restores_visible() {
    let label = "offscreen-test-show";
    begin(label).unwrap();
    assert!(defer_show(label, rect(7, 8, 9, 10)));
    let mut seen = None;
    finish(label, rect(0, 0, 1, 1), |plan| seen = Some(plan));
    let plan = seen.unwrap();
    assert!(plan.visible);
    assert_eq!(physical(plan.bounds), physical(rect(7, 8, 9, 10)));
}

#[test]
fn concurrent_capture_of_same_tab_is_rejected_with_hidden_code() {
    let label = "offscreen-test-busy";
    begin(label).unwrap();
    let err = begin(label).unwrap_err();
    assert!(
        matches!(err, AgentBrowserError::Unsupported(m) if m.starts_with("BROWSER_USER_TAB_HIDDEN: "))
    );
    finish(label, rect(0, 0, 1, 1), |_| {});
    begin(label).unwrap();
    finish(label, rect(0, 0, 1, 1), |_| {});
}

#[test]
fn only_linux_skips_offscreen_capture() {
    assert!(!offscreen_capture_on("linux"));
    assert!(offscreen_capture_on("windows"));
    assert!(offscreen_capture_on("macos"));
}

#[test]
fn hidden_error_carries_reason() {
    let err = hidden_error("主窗口已最小化");
    assert!(
        matches!(err, AgentBrowserError::Unsupported(m) if m.starts_with("BROWSER_USER_TAB_HIDDEN: ") && m.contains("主窗口已最小化"))
    );
}
