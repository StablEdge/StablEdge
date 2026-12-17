//! 连接类浮层挂在 App 上：扫码轮询的回包只认在路上的那轮、回包怎么推进向导、粘贴归浮层、
//! 关浮层时作废扫码不崩、`/connect` 入口按宿主能力。这里的 App 没有连接：要调宿主的一步都会拿到
//! 「未连接」，正好看失败怎么收场。

use std::sync::mpsc;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::flow::scan;
use super::key;
use crate::app::{App, Overlay, Screen};
use crate::bridge::Fallback;
use crate::connect::app_plugins::UNSUPPORTED;
use crate::connect::center::Center;
use crate::connect::plugins::PluginManage;
use crate::connect::wizard::{Stage, Wizard};
use crate::connect::ConnectOverlay;
use crate::i18n::t;
use crate::msg::RemoteError;
use crate::protocol::connect::caps;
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
const POLL_ID: u64 = 7;

fn chat_app(capabilities: &[&str]) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

/// 开着向导、正在扫码；`poll` 是在路上那轮的请求号。
fn scanning(app: &mut App, poll: Option<u64>) {
    let mut wizard = Wizard::new(Vec::new(), String::new());
    let mut s = scan();
    s.poll = poll;
    wizard.stage = Stage::Scan(s);
    let center = Center {
        wizard: Some(wizard),
        ..Center::default()
    };
    app.overlay = Some(Overlay::Connect(Box::new(ConnectOverlay::Center(center))));
}

fn center(app: &App) -> Option<&Center> {
    match &app.overlay {
        Some(Overlay::Connect(panel)) => match &**panel {
            ConnectOverlay::Center(center) => Some(center),
            _ => None,
        },
        _ => None,
    }
}

fn wizard(app: &App) -> &Wizard {
    center(app)
        .and_then(|c| c.wizard.as_ref())
        .expect("向导还开着")
}

fn flash(app: &App) -> Option<&str> {
    app.flash.as_ref().map(|(text, _)| text.as_str())
}

#[test]
fn connect_owns_only_the_poll_in_flight() {
    let mut app = chat_app(&[]);
    assert!(!app.connect_owns(POLL_ID));
    scanning(&mut app, Some(POLL_ID));
    assert!(app.connect_owns(POLL_ID));
    assert!(!app.connect_owns(POLL_ID + 1));
    scanning(&mut app, None);
    assert!(!app.connect_owns(POLL_ID));
    let plugins = ConnectOverlay::Plugins(PluginManage::default());
    app.overlay = Some(Overlay::Connect(Box::new(plugins)));
    assert!(!app.connect_owns(POLL_ID));
}

#[test]
fn unknown_poll_state_reply_stops_without_finishing() {
    let mut app = chat_app(&[]);
    scanning(&mut app, Some(POLL_ID));
    app.connect_reply(Ok(json!({"state": "brand_new_state"})));
    let s = wizard(&app).scan().expect("仍在扫码");
    assert_eq!(s.state, "brand_new_state");
    assert_eq!(s.poll, None);
    assert!(wizard(&app).error.is_none());
    assert!(flash(&app).is_none());
}

#[test]
fn waiting_reply_without_bridge_reports_not_connected() {
    let mut app = chat_app(&[]);
    scanning(&mut app, Some(POLL_ID));
    app.connect_reply(Ok(json!({"state": "waiting"})));
    let w = wizard(&app);
    assert_eq!(w.scan().and_then(|s| s.poll), None);
    assert_eq!(w.error, Some(t("tui:common.notConnected")));
}

#[test]
fn error_reply_keeps_wizard_with_message() {
    let mut app = chat_app(&[]);
    scanning(&mut app, Some(POLL_ID));
    let error = RemoteError {
        message: "boom".into(),
        ..RemoteError::default()
    };
    app.connect_reply(Err(error.clone()));
    assert_eq!(wizard(&app).error, Some(error.to_string()));
    assert!(!app.connect_owns(POLL_ID));
}

#[test]
fn confirmed_reply_that_cannot_finish_keeps_wizard() {
    let mut app = chat_app(&[]);
    scanning(&mut app, Some(POLL_ID));
    app.connect_reply(Ok(json!({"state": "confirmed"})));
    let w = wizard(&app);
    assert!(w.error.is_some());
    assert!(w.scan().is_some_and(|s| !s.identity_changed));
}

#[test]
fn reply_for_other_overlay_is_put_back() {
    let mut app = chat_app(&[]);
    app.connect_reply(Ok(Value::Null));
    assert!(app.overlay.is_none());
    let plugins = ConnectOverlay::Plugins(PluginManage::default());
    app.overlay = Some(Overlay::Connect(Box::new(plugins)));
    app.connect_reply(Ok(Value::Null));
    assert!(matches!(app.overlay, Some(Overlay::Connect(_))));
}

#[test]
fn paste_goes_to_the_open_connect_overlay() {
    let mut app = chat_app(&[]);
    assert!(!app.connect_paste("x"));
    let panel = PluginManage {
        path: Some(String::new()),
        ..PluginManage::default()
    };
    app.overlay = Some(Overlay::Connect(Box::new(ConnectOverlay::Plugins(panel))));
    assert!(app.connect_paste("/tmp/a.seplugin\n"));
    let Some(Overlay::Connect(panel)) = &app.overlay else {
        panic!("面板还开着")
    };
    let ConnectOverlay::Plugins(panel) = &**panel else {
        panic!("插件面板")
    };
    assert_eq!(panel.path.as_deref(), Some("/tmp/a.seplugin"));
    // 没有输入行的面板也吞掉粘贴，不漏到主输入框。
    let empty = ConnectOverlay::Center(Center::default());
    app.overlay = Some(Overlay::Connect(Box::new(empty)));
    assert!(app.connect_paste("x"));
}

#[test]
fn esc_while_scanning_closes_wizard_and_drop_is_safe_without_bridge() {
    let mut app = chat_app(&[]);
    scanning(&mut app, Some(POLL_ID));
    let Some(Overlay::Connect(panel)) = app.overlay.take() else {
        panic!("面板开着")
    };
    app.connect_key(panel, key(KeyCode::Esc));
    assert!(center(&app).is_some_and(|c| c.wizard.is_none()));
    scanning(&mut app, Some(POLL_ID));
    let Some(Overlay::Connect(panel)) = app.overlay.take() else {
        panic!("面板开着")
    };
    app.connect_drop(panel);
    assert!(app.overlay.is_none());
}

#[test]
fn connect_command_respects_host_capabilities_and_usage() {
    let mut app = chat_app(&[]);
    app.run_command("connect");
    assert!(app.overlay.is_none());
    assert_eq!(flash(&app), Some(t(UNSUPPORTED).as_str()));
    app.run_command("connect plugins");
    assert!(app.overlay.is_none());
    app.run_command("connect bogus");
    assert_eq!(flash(&app), Some(t("tui:connect.usage").as_str()));
    app.run_command("connect install");
    let usage = t("tui:plugin.manage.installUsage");
    assert_eq!(flash(&app), Some(usage.as_str()));
    // 不报能力清单的老宿主没有这些方法：入口照样藏起来，不去调。
    app.host = HostInfo::parse(&json!({}));
    app.run_command("connect");
    assert!(app.overlay.is_none());
    assert!(!app.host.lists(caps::PLUGIN_INSTALL));
}

#[test]
fn center_opens_with_overview_error_when_disconnected() {
    let mut app = chat_app(&[caps::CONNECT_OVERVIEW]);
    app.run_command("connect");
    let c = center(&app).expect("连接中心开着");
    assert!(c.overview_error.is_some());
    assert!(c.wizard.is_none());
}
