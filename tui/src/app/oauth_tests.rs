//! 授权浮层挂在 App 上：了结推送只认正在等的那次、Esc / 粘贴归浮层、断线收起、入口按宿主能力。
//! 这里的 App 没有连接：要调宿主的一步都会拿到「未连接」，正好看失败怎么收场。

use std::sync::mpsc;

use crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};

use super::*;
use crate::app::Screen;
use crate::bridge::Fallback;
use crate::protocol::events;
use crate::protocol::host_info::{HostInfo, CLI_LOGIN, MCP_OAUTH, PLUGIN_OAUTH};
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

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

fn flow(flow_id: &str, manual_paste: bool) -> Flow {
    Flow {
        domain: Domain::Plugin,
        flow_id: flow_id.to_owned(),
        url: "https://auth.example/authorize".to_owned(),
        user_code: None,
        expires_at: oauth::now_ms() + 60_000,
        browser_opened: false,
        manual_paste,
        qr_modules: None,
    }
}

/// 开着一个在等 `f1` 的插件授权浮层。
fn waiting_app() -> App {
    let mut app = chat_app(json!([PLUGIN_OAUTH]));
    let mut panel = OAuthPanel::new(Domain::Plugin, "mail", "Mail", Stage::Starting);
    panel.start(flow("f1", true));
    app.overlay = Some(Overlay::OAuth(Box::new(panel)));
    app
}

fn open(app: &App) -> bool {
    matches!(app.overlay, Some(Overlay::OAuth(_)))
}

fn last(app: &App) -> Option<&Block> {
    app.transcript.blocks.last()
}

fn esc() -> KeyEvent {
    KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)
}

#[test]
fn success_closes_the_panel_and_refetches_capabilities() {
    let mut app = waiting_app();
    app.capabilities = Some(Vec::new());
    app.on_event(
        events::PLUGIN_OAUTH_COMPLETED,
        json!({"flow_id": "f1", "plugin_id": "mail", "ok": true}),
    );
    assert!(!open(&app));
    assert!(app.capabilities.is_none());
    assert!(
        matches!(last(&app), Some(Block::Notice(text)) if text == &tf(DONE_KEY, &[("name", "Mail")]))
    );
}

#[test]
fn other_flows_and_other_domains_are_ignored() {
    let mut app = waiting_app();
    app.on_event(
        events::PLUGIN_OAUTH_COMPLETED,
        json!({"flow_id": "f0", "ok": true}),
    );
    app.on_event(
        events::MCP_OAUTH_COMPLETED,
        json!({"flow_id": "f1", "ok": true}),
    );
    assert!(open(&app));
    assert!(app.transcript.blocks.is_empty());
}

#[test]
fn failure_goes_to_the_transcript() {
    let mut app = waiting_app();
    let failed = json!({"flow_id": "f1", "ok": false, "error_code": "X_DENIED"});
    app.on_event(events::PLUGIN_OAUTH_COMPLETED, failed);
    assert!(!open(&app));
    assert!(matches!(
        last(&app),
        Some(Block::Error { title, message }) if title == &t(FAILED_TITLE_KEY) && message.contains("X_DENIED")
    ));
}

#[test]
fn paste_lands_in_the_panel_not_the_editor() {
    let mut app = waiting_app();
    app.on_input(Event::Paste(
        "http://127.0.0.1:1/cb?code=c&state=s".to_owned(),
    ));
    assert!(app.editor.is_empty());
    let Some(Overlay::OAuth(panel)) = &app.overlay else {
        panic!("浮层还开着");
    };
    assert!(matches!(&panel.stage, Stage::Flow { input, .. } if input.ends_with("state=s")));
}

#[test]
fn esc_cancels_and_closes() {
    let mut app = waiting_app();
    app.on_key(esc());
    assert!(!open(&app));
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t(CANCELLED_KEY))
    );
    // 宿主后来推的了结（取消）不再有人认。
    app.on_event(
        events::PLUGIN_OAUTH_COMPLETED,
        json!({"flow_id": "f1", "ok": false}),
    );
    assert!(app.transcript.blocks.is_empty());
}

#[test]
fn chooser_closes_without_the_host() {
    let mut app = chat_app(json!([PLUGIN_OAUTH]));
    let credential =
        oauth::parse_credentials(&json!([{"credential_id": "a"}, {"credential_id": "b"}]));
    let stage = Stage::Choose {
        credentials: credential,
        cursor: 0,
    };
    app.overlay = Some(Overlay::OAuth(Box::new(OAuthPanel::new(
        Domain::Plugin,
        "mail",
        "Mail",
        stage,
    ))));
    app.on_key(esc());
    assert!(!open(&app));
    assert!(app.flash.is_none());
}

#[test]
fn disconnect_closes_the_panel_with_a_warning() {
    let mut app = waiting_app();
    assert!(app.oauth_ticking());
    app.oauth_interrupted();
    assert!(!open(&app));
    assert!(matches!(last(&app), Some(Block::Warn(text)) if text == &t(INTERRUPTED_KEY)));
    assert!(!app.oauth_ticking());
}

#[test]
fn entry_needs_the_capability() {
    let mut app = chat_app(json!([MCP_OAUTH]));
    app.begin_auth("plugin", "mail", "Mail");
    assert!(!open(&app));
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t(UNSUPPORTED_KEY))
    );
    // 别的种类不是授权入口。
    app.flash = None;
    app.begin_auth("skill", "pptx", "PPT");
    assert!(app.flash.is_none() && !open(&app));
}

#[test]
fn begin_failure_closes_the_panel() {
    let mut app = chat_app(json!([MCP_OAUTH]));
    app.begin_auth("mcp", "jira", "Jira");
    assert!(!open(&app));
    assert!(
        matches!(last(&app), Some(Block::Error { title, .. }) if title == &t(FAILED_TITLE_KEY))
    );
}

#[test]
fn forge_login_needs_the_capability() {
    let mut app = chat_app(json!([PLUGIN_OAUTH, CLI_LOGIN]));
    app.forge_login("git.example");
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t(FORGE_UNSUPPORTED_KEY))
    );
    assert!(!open(&app) && app.transcript.blocks.is_empty());
    let mut app = chat_app(json!([FORGE_OAUTH]));
    app.forge_login("");
    assert!(!open(&app));
    assert!(
        matches!(last(&app), Some(Block::Error { title, .. }) if title == &t(FAILED_TITLE_KEY))
    );
}

#[test]
fn device_login_done_says_signed_in() {
    let mut app = chat_app(json!([CLI_LOGIN]));
    let mut panel = OAuthPanel::new(Domain::Cli, "gh", "gh", Stage::Starting);
    panel.start(Flow {
        domain: Domain::Cli,
        ..flow("c1", false)
    });
    app.overlay = Some(Overlay::OAuth(Box::new(panel)));
    app.on_event(
        events::CLI_OAUTH_COMPLETED,
        json!({"flow_id": "c1", "ok": true}),
    );
    assert!(!open(&app));
    assert!(
        matches!(last(&app), Some(Block::Notice(text)) if text == &tf(DEVICE_DONE_KEY, &[("name", "gh")]))
    );
}

#[test]
fn closing_run_yourself_refetches_capabilities() {
    let mut app = chat_app(json!([CLI_LOGIN]));
    app.capabilities = Some(Vec::new());
    let stage = Stage::RunYourself {
        command_line: "gh auth login".to_owned(),
    };
    let panel = OAuthPanel::new(Domain::Cli, "gh", "gh", stage);
    app.overlay = Some(Overlay::OAuth(Box::new(panel)));
    app.on_key(esc());
    assert!(!open(&app));
    assert!(app.capabilities.is_none());
    assert!(app.flash.is_none());
}

#[test]
fn auth_command_lists_and_finds_entries() {
    let mut app = chat_app(json!([PLUGIN_OAUTH, MCP_OAUTH]));
    let caps = json!({"groups": [
        {"kind": "plugin", "items": [{"id": "mail", "name": "Mail", "needs_oauth": true}]},
        {"kind": "mcp", "items": [{"id": "jira", "name": "Jira", "needs_oauth": true, "oauth_authorized": true}]},
    ]});
    app.capabilities = Some(crate::slash::parse_capabilities(&caps, &app.host));
    app.auth_command("");
    assert!(
        matches!(last(&app), Some(Block::Notice(text)) if text == &tf(PENDING_KEY, &[("names", "Mail")]))
    );
    app.auth_command("nope");
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(tf(NOT_FOUND_KEY, &[("name", "nope")]))
    );
    // 找到了就走入口（没连接：发起失败、浮层收起）。
    app.auth_command("JIRA");
    assert!(!open(&app));
    assert!(
        matches!(last(&app), Some(Block::Error { title, .. }) if title == &t(FAILED_TITLE_KEY))
    );
}

/// 不认识的推送（例如以后的管理类变更通知）照旧忽略：浮层、对话流都不动（方案 C t1e 不新增事件）。
#[test]
fn unknown_events_are_ignored() {
    let mut app = waiting_app();
    let blocks = app.transcript.blocks.len();
    app.on_event("manage_changed", json!({}));
    assert!(open(&app));
    assert_eq!(app.transcript.blocks.len(), blocks);
}
