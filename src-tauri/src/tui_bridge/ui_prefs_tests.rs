use super::*;
use crate::tui_bridge::protocol_ui_prefs::fields;

/// 字面值钉死：客户端 `tui/src/protocol/ui_prefs.rs` 逐字照抄，两边各有一条同样的单测。
#[test]
fn wire_literals_match_the_client() {
    assert_eq!(methods::UI_PREF_SET, "settings.ui_pref.set");
    assert_eq!(events::UI_PREFS_CHANGED, "ui_prefs_changed");
    assert_eq!(capabilities::UI_PREFS, "settings.ui_prefs");
    assert_eq!(CAPABILITIES, ["settings.ui_prefs"]);
    assert_eq!(fields::UI_PREFS, "ui_prefs");
    assert_eq!(fields::EXPAND_PROCESS_FOLDS, "expand_process_folds");
    assert_eq!(fields::KEY, "key");
    assert_eq!(fields::VALUE, "value");
}

/// 偏好表的键与取值同图形版前端。
#[test]
fn preference_key_and_values_match_the_desktop_app() {
    assert_eq!(prefs::EXPAND_PROCESS_FOLDS, "chat.expandProcessFolds");
    assert_eq!(prefs::ON, "1");
    assert_eq!(prefs::OFF, "0");
}

#[test]
fn only_one_counts_as_on() {
    assert!(is_on(Some("1")));
    for raw in [
        None,
        Some("0"),
        Some(""),
        Some("true"),
        Some(" 1"),
        Some("yes"),
    ] {
        assert!(!is_on(raw), "{raw:?}");
    }
}

#[test]
fn stored_value_round_trips() {
    assert_eq!(stored_value(true), "1");
    assert_eq!(stored_value(false), "0");
    for on in [true, false] {
        assert_eq!(is_on(Some(stored_value(on))), on);
    }
}

#[test]
fn payload_carries_the_switch() {
    assert_eq!(payload(true)[fields::EXPAND_PROCESS_FOLDS], true);
    assert_eq!(payload(false)[fields::EXPAND_PROCESS_FOLDS], false);
}

#[test]
fn record_reports_changes_only() {
    let mut last = None;
    assert!(record(&mut last, false), "第一次告诉终端算变了");
    assert!(!record(&mut last, false));
    assert!(record(&mut last, true));
    assert!(!record(&mut last, true));
    assert!(record(&mut last, false));
}

#[test]
fn other_preference_keys_are_ignored() {
    // 别的键不推送、不记（`ui.locale` 由 `locale` 管）。
    assert_eq!(on_preference_set("ui.locale", "1"), None);
    assert_eq!(on_preference_set("chat.somethingElse", "1"), None);
}

#[test]
fn only_the_set_method_is_routed_here() {
    assert!(handles("settings.ui_pref.set"));
    assert!(!handles("settings.safety"));
    assert!(!handles("settings.ui_pref"));
}
