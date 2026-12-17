//! 管理面板挂在 App 上：入口跟宿主能力走、`manage_changed` 让能力目录作废、未知推送不理、
//! 按键和粘贴归面板。这里的 App 没有连接：要调宿主的一步都拿到「未连接」。

use std::sync::mpsc;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use crate::app::{App, Overlay, Screen};
use crate::bridge::Fallback;
use crate::i18n::t;
use crate::manage::{ManageOverlay, ManagePanel, Tab, View};
use crate::protocol::host_info::{HostInfo, MANAGE_LIST};
use crate::protocol::manage::events::MANAGE_CHANGED;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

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

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

fn with_panel(app: &mut App, view: View) {
    let mut panel = ManagePanel::new(Tab::Cli, Vec::new(), false);
    panel.view = view;
    app.overlay = Some(Overlay::Manage(Box::new(ManageOverlay::Panel(panel))));
}

fn open(app: &App) -> bool {
    matches!(app.overlay, Some(Overlay::Manage(_)))
}

fn flashed(app: &App) -> Option<&str> {
    app.flash.as_ref().map(|(text, _)| text.as_str())
}

fn press(app: &mut App, code: KeyCode) {
    let Some(Overlay::Manage(overlay)) = app.overlay.take() else {
        panic!("panel not open");
    };
    app.manage_key(overlay, KeyEvent::new(code, KeyModifiers::NONE));
}

#[test]
fn old_host_gets_a_hint_instead_of_a_panel() {
    let mut app = chat_app(json!([]));
    app.open_manage(Tab::Skills, None);
    assert!(!open(&app));
    assert_eq!(flashed(&app), Some(t("tui:manage.hostTooOld").as_str()));
    app.flash = None;
    app.manage_shortcut();
    assert!(!open(&app) && app.flash.is_some());
}

#[test]
fn list_failure_does_not_open_the_panel() {
    let mut app = chat_app(json!([MANAGE_LIST]));
    app.open_manage(Tab::Mcp, Some("x"));
    assert!(!open(&app));
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(Block::Error { .. })
    ));
}

#[test]
fn bad_arguments_show_usage() {
    let mut app = chat_app(json!([MANAGE_LIST]));
    app.manage_command("nonsense");
    assert_eq!(flashed(&app), Some(t("tui:manage.usage").as_str()));
    app.flash = None;
    app.manage_command("install");
    assert_eq!(flashed(&app), Some(t("tui:manage.usage").as_str()));
}

#[test]
fn manage_changed_drops_the_capability_directory() {
    let mut app = chat_app(json!([MANAGE_LIST]));
    app.capabilities = Some(Vec::new());
    with_panel(&mut app, View::List);
    app.on_event(MANAGE_CHANGED, json!({"kind": "skill"}));
    assert!(app.capabilities.is_none());
    assert!(open(&app));
}

#[test]
fn unknown_events_are_ignored() {
    let mut app = chat_app(json!([MANAGE_LIST]));
    app.capabilities = Some(Vec::new());
    with_panel(&mut app, View::List);
    app.on_event("manage_changed_v2", json!({"kind": "skill"}));
    app.on_event("", Value::Null);
    assert!(app.capabilities.is_some());
    assert!(open(&app));
}

#[test]
fn esc_steps_back_then_closes_and_paste_goes_to_the_panel() {
    let mut app = chat_app(json!([MANAGE_LIST]));
    assert!(!app.manage_paste("p"));
    with_panel(&mut app, View::InstallPath(String::new()));
    assert!(app.manage_paste("pkg"));
    match &app.overlay {
        Some(Overlay::Manage(overlay)) => {
            let ManageOverlay::Panel(panel) = overlay.as_ref();
            assert!(matches!(&panel.view, View::InstallPath(path) if path == "pkg"));
        }
        _ => panic!("panel not open"),
    }
    press(&mut app, KeyCode::Esc);
    assert!(open(&app));
    press(&mut app, KeyCode::Esc);
    assert!(!open(&app));
    assert!(!app.manage_paste("p"));
}
