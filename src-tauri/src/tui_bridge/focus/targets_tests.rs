//! `targets.rs` 的单测：视觉目标核实（显示器 / 窗口不在、终端版自己的窗口）与默认终端规则。

use super::*;

fn display(index: u32) -> DisplayInfo {
    DisplayInfo {
        index,
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        scale_factor: 1.0,
        primary: index == 0,
    }
}

fn window(hwnd: i64, pid: u32) -> WindowInfo {
    WindowInfo {
        hwnd,
        title: "build".into(),
        process_name: "Code.exe".into(),
        pid,
        width: 800,
        height: 600,
        minimized: false,
    }
}

#[test]
fn missing_displays_and_windows_are_unavailable() {
    let none = SelfExclusion::default();
    let gone = resolve_visual(
        FocusTarget::Display { index: 3 },
        None,
        FocusRegions::default(),
        &[display(0)],
        &[],
        &none,
    );
    assert_eq!(gone.unwrap_err().code, codes::FOCUS_TARGET_UNAVAILABLE);
    let closed = resolve_visual(
        FocusTarget::Window { hwnd: 9 },
        None,
        FocusRegions::default(),
        &[],
        &[window(1, 10)],
        &none,
    );
    assert_eq!(closed.unwrap_err().code, codes::FOCUS_TARGET_UNAVAILABLE);
}

#[test]
fn the_clients_own_windows_cannot_be_watched() {
    let own = SelfExclusion {
        hwnds: HashSet::new(),
        pids: HashSet::from([10]),
    };
    let error = resolve_visual(
        FocusTarget::Window { hwnd: 1 },
        None,
        FocusRegions::default(),
        &[],
        &[window(1, 10)],
        &own,
    );
    assert_eq!(error.unwrap_err().code, codes::FOCUS_TARGET_UNAVAILABLE);
}

#[test]
fn only_the_clients_own_window_of_a_multi_window_process_is_refused() {
    // 终端版在窗口 1 里；同一个进程的窗口 2 照常可盯。
    let own = SelfExclusion {
        hwnds: HashSet::from([1]),
        pids: HashSet::new(),
    };
    let windows = [window(1, 10), window(2, 10)];
    let refused = resolve_visual(
        FocusTarget::Window { hwnd: 1 },
        None,
        FocusRegions::default(),
        &[],
        &windows,
        &own,
    );
    assert_eq!(refused.unwrap_err().code, codes::FOCUS_TARGET_UNAVAILABLE);
    let sibling = resolve_visual(
        FocusTarget::Window { hwnd: 2 },
        None,
        FocusRegions::default(),
        &[],
        &windows,
        &own,
    )
    .unwrap();
    assert_eq!(sibling.key, "window:2");
}

#[test]
fn windows_remember_where_they_came_from() {
    let item = resolve_visual(
        FocusTarget::Window { hwnd: 1 },
        Some("mine".into()),
        FocusRegions::default(),
        &[],
        &[window(1, 10)],
        &SelfExclusion::default(),
    )
    .unwrap();
    assert_eq!(item.key, "window:1");
    assert_eq!(item.label, "mine");
    assert_eq!(item.kind, WatchKind::Window);
    let saved = item.saved_window.unwrap();
    assert_eq!(saved.process_name, "Code.exe");
    assert_eq!(saved.title, "build");
}

#[test]
fn default_terminal_rules_match_the_gui() {
    let rules = default_rules();
    assert_eq!(rules.keywords.len(), 6);
    assert!(rules.exit_code);
    assert!(rules.ignore.is_empty());
    assert!(rules.validate().is_ok());
    assert_eq!(key_of(&FocusTarget::Display { index: 2 }), "display:2");
}
