use std::sync::mpsc;

use super::*;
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

#[test]
fn hello_without_ui_prefs_means_off() {
    assert!(!expand_from_hello(&json!({})));
    assert!(!expand_from_hello(&json!({"host": {"capabilities": []}})));
    assert!(!expand_from_hello(
        &json!({"host": {"ui_prefs": {"expand_process_folds": "1"}}})
    ));
    assert!(expand_from_hello(
        &json!({"host": {"ui_prefs": {"expand_process_folds": true}}})
    ));
}

#[test]
fn switch_argument_toggles_or_sets() {
    assert_eq!(parse_switch("", false), Some(true));
    assert_eq!(parse_switch("  ", true), Some(false));
    assert_eq!(parse_switch("on", false), Some(true));
    assert_eq!(parse_switch("ON", true), Some(true));
    assert_eq!(parse_switch("off", true), Some(false));
    assert_eq!(parse_switch("maybe", true), None);
}

#[test]
fn only_expand_arguments_go_to_the_switch() {
    assert_eq!(expand_args("expand"), Some(""));
    assert_eq!(expand_args("  Expand  off "), Some("off"));
    assert_eq!(expand_args(""), None);
    assert_eq!(expand_args("expander"), None);
    assert_eq!(expand_args("bundle"), None);
}

#[test]
fn locale_and_prefs_pushes_are_routed_here() {
    assert!(is_pref_push(events::UI_LOCALE_CHANGED));
    assert!(is_pref_push(UI_PREFS_CHANGED));
    assert!(!is_pref_push(events::AUTH_CHANGED));
}

#[test]
fn hello_and_push_set_the_tool_group_default() {
    let mut app = app_with(json!([]));
    app.apply_hello_ui_prefs(&json!({"host": {"ui_prefs": {"expand_process_folds": true}}}));
    assert!(app.transcript.expand_groups);
    app.on_event(UI_PREFS_CHANGED, json!({"expand_process_folds": false}));
    assert!(!app.transcript.expand_groups);
    app.on_event(UI_PREFS_CHANGED, json!({"expand_process_folds": true}));
    assert!(app.transcript.expand_groups);
    // 老宿主（重连到没有这项的宿主）按关。
    app.apply_hello_ui_prefs(&json!({}));
    assert!(!app.transcript.expand_groups);
}

#[test]
fn switching_needs_the_capability_and_sends_nothing_otherwise() {
    let mut app = app_with(json!([]));
    let before = app.transcript.blocks.len();
    app.expand_folds_command("on");
    assert!(app.flash.is_some(), "宿主没列 settings.ui_prefs 只闪一句");
    assert_eq!(app.transcript.blocks.len(), before);
    assert!(!app.transcript.expand_groups);
}

#[test]
fn bad_switch_only_flashes_usage() {
    let mut app = app_with(json!([CAPABILITY]));
    let before = app.transcript.blocks.len();
    app.expand_folds_command("maybe");
    assert!(app.flash.is_some());
    assert_eq!(app.transcript.blocks.len(), before, "认不出的开关不发请求");
}

#[test]
fn failed_switch_reports_and_keeps_the_local_default() {
    // 没连宿主：调用失败，给出错误提示，本地开关不变。
    let mut app = app_with(json!([CAPABILITY]));
    let before = app.transcript.blocks.len();
    app.expand_folds_command("on");
    assert!(!app.transcript.expand_groups);
    assert!(matches!(
        app.transcript.blocks.get(before),
        Some(Block::Error { .. })
    ));
}

#[test]
fn settings_section_shows_the_switch_only_when_listed() {
    let mut app = app_with(json!([CAPABILITY]));
    app.ui_prefs_section();
    let shown = |app: &App| match app.transcript.blocks.last() {
        Some(Block::Notice(text)) => text.clone(),
        _ => String::new(),
    };
    assert_eq!(
        shown(&app),
        t!(
            "tui:settings.expandFolds.line",
            state = t("tui:settings.expandFolds.off")
        )
    );
    let mut old = app_with(json!([]));
    old.ui_prefs_section();
    assert_eq!(shown(&old), t("tui:settings.expandFolds.unsupported"));
}
