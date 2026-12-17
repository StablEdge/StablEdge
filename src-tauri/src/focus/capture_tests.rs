//! `capture.rs` 的单测：目标的 JSON 形状、显示器取帧错误归类、进程名；外加一条要桌面会话的冒烟测试。

use super::*;

#[test]
fn targets_round_trip_through_json_with_a_kind_tag() {
    let window = FocusTarget::Window { hwnd: 42 };
    let json = serde_json::to_value(&window).unwrap();
    assert_eq!(json, serde_json::json!({ "kind": "window", "hwnd": 42 }));
    let portal = FocusTarget::Portal { id: "p-1".into() };
    let json = serde_json::to_value(&portal).unwrap();
    assert_eq!(json, serde_json::json!({ "kind": "portal", "id": "p-1" }));
    assert_eq!(serde_json::from_value::<FocusTarget>(json).unwrap(), portal);
    let display: FocusTarget =
        serde_json::from_value(serde_json::json!({ "kind": "display", "index": 1 })).unwrap();
    assert_eq!(display, FocusTarget::Display { index: 1 });
}

#[cfg(feature = "focus-screen")]
#[test]
fn unplugged_monitors_stop_watching_but_other_failures_retry() {
    let gone = display_capture_error(ScreenCaptureError::NoSuchMonitor { index: 2, count: 1 });
    assert_eq!(
        gone,
        CaptureError::Gone("没有第 2 块显示器（共 1 块）".into())
    );
    let failed = display_capture_error(ScreenCaptureError::Failed("GetDIBits 失败".into()));
    assert_eq!(
        failed,
        CaptureError::Failed("截取显示器失败：GetDIBits 失败".into())
    );
}

#[cfg(feature = "focus-screen")]
#[test]
fn process_paths_shrink_to_their_file_name() {
    assert_eq!(
        file_name(r"C:\Program Files\WindowsApps\WindowsTerminal.exe"),
        "WindowsTerminal.exe"
    );
    assert_eq!(file_name("Feishu.exe"), "Feishu.exe");
}

/// 需要桌面会话：`cargo test --lib focus::capture -- --ignored --nocapture`
#[cfg(feature = "focus-screen")]
#[test]
#[ignore]
fn smoke_lists_and_captures_real_targets() {
    let windows = list_windows();
    for window in windows.iter().take(15) {
        eprintln!(
            "{:>10} {:<28} {}x{} min={} {}",
            window.hwnd,
            window.process_name,
            window.width,
            window.height,
            window.minimized,
            window.title
        );
    }
    let displays = list_displays().expect("displays");
    assert!(!displays.is_empty());
    let frame = capture(&FocusTarget::Display { index: 0 }).expect("display frame");
    eprintln!("display 0: {}x{}", frame.width(), frame.height());
    if let Some(window) = windows.iter().find(|w| !w.minimized) {
        let frame = capture(&FocusTarget::Window { hwnd: window.hwnd }).expect("window frame");
        let out = std::env::temp_dir().join("stabledge-focus-window-smoke.png");
        frame.save(&out).unwrap();
        eprintln!("window {} -> {}", window.title, out.display());
    }
}
