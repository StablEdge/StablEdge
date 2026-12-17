//! `focus.rs` 的单测：实测结果 + 选择方式 → `focus_capabilities` 的返回值。

use super::*;

const LIST: SelectionMode = SelectionMode {
    selection: Some(FocusSelection::List),
    dialog_monitor: false,
    dialog_window: false,
    windows_include_overlap: false,
    reason: None,
};

fn available(yes: bool, reason: Option<&str>) -> FocusCaptureAvailability {
    FocusCaptureAvailability {
        available: yes,
        reason: reason.map(str::to_owned),
    }
}

#[test]
fn the_list_mode_follows_the_measured_probe() {
    assert_eq!(
        capabilities_from((Err("no_display"), Ok(())), LIST, Some(" X11\n".to_owned())),
        FocusCapabilities {
            screens: available(false, Some("no_display")),
            windows: available(true, None),
            selection: Some(FocusSelection::List),
            windows_include_overlap: false,
            session_type: Some("x11".to_owned()),
        }
    );

    let nothing = capabilities_from((Err("no_display"), Err("no_window")), LIST, None);
    assert_eq!(nothing.selection, None);
    assert_eq!(nothing.windows.reason.as_deref(), Some("no_window"));
    let blank = capabilities_from((Ok(()), Ok(())), LIST, Some("  ".to_owned()));
    assert_eq!(blank.session_type, None);
}

#[test]
fn the_system_dialog_mode_follows_the_offered_source_types() {
    let dialog = SelectionMode {
        selection: Some(FocusSelection::SystemDialog),
        dialog_monitor: true,
        dialog_window: false,
        ..LIST
    };
    // 实测在系统弹框方式下不算数（弹框前截不到画面）。
    let caps = capabilities_from(
        (Err("no_display"), Err("no_window")),
        dialog,
        Some("wayland".to_owned()),
    );
    assert_eq!(caps.screens, available(true, None));
    assert_eq!(caps.windows, available(false, Some(REASON_NO_SOURCE_TYPES)));
    assert_eq!(caps.selection, Some(FocusSelection::SystemDialog));
}

#[test]
fn without_a_capture_backend_both_kinds_carry_its_reason() {
    let none = SelectionMode {
        selection: None,
        reason: Some("no_portal"),
        ..LIST
    };
    let caps = capabilities_from((Ok(()), Ok(())), none, None);
    assert_eq!(caps.screens, available(false, Some("no_portal")));
    assert_eq!(caps.windows, available(false, Some("no_portal")));
    assert_eq!(caps.selection, None);
}

#[test]
fn overlap_is_only_reported_when_windows_can_be_watched() {
    let overlapping = SelectionMode {
        windows_include_overlap: true,
        ..LIST
    };
    assert!(capabilities_from((Ok(()), Ok(())), overlapping, None).windows_include_overlap);
    assert!(
        !capabilities_from((Ok(()), Err("no_window")), overlapping, None).windows_include_overlap
    );
}
