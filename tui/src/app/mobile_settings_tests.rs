//! 安全公钥确认卡挂在 App 上：能力位来自宿主清单、请求弹卡、了结收卡并写一行、多张排队、
//! decide 回 `resolved: false` 时收卡并提示、到点收卡。这里的 App 没有连接，不真的调宿主。

use std::sync::mpsc;

use crossterm::event::KeyCode;
use serde_json::json;

use super::*;
use crate::app::Screen;
use crate::bridge::Fallback;
use crate::mobile::MobileCaps;
use crate::protocol::events;
use crate::protocol::host_info::{HostInfo, MOBILE_DEVICE_SAFETY, MOBILE_RELAY, MOBILE_SAFETY_KEY};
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
/// 远远过了安静期、还没到期的时刻（相对现在，毫秒）。
const LATER_MS: i64 = 5_000;
const WAIT_MS: i64 = 60_000;

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    // 同 `set_mobile` 的头两步（不碰全局的命令可见性）。
    app.mobile.caps = MobileCaps::of(&app.host);
    app.mobile
        .apply(&json!({"available": true, "enabled": true, "devices": []}));
    app
}

fn request(id: &str, expires_at: i64) -> Value {
    json!({
        "request_id": id, "device_id": "dev-1", "device_name": "Pixel", "model": "P8",
        "fingerprint": "D12F B2A6 953F 71CA", "expires_at": expires_at,
    })
}

fn front(app: &App) -> Option<&str> {
    app.mobile.safety_key().map(|p| p.request_id.as_str())
}

fn last(app: &App) -> Option<&Block> {
    app.transcript.blocks.last()
}

fn line(key: &str) -> String {
    tf(key, &[("name", "Pixel")])
}

#[test]
fn set_mobile_takes_caps_from_the_host_list() {
    let mut app = chat_app(json!([
        MOBILE_RELAY,
        MOBILE_DEVICE_SAFETY,
        MOBILE_SAFETY_KEY
    ]));
    app.mobile.caps = MobileCaps::default();
    app.set_mobile(&json!({"available": false}));
    assert!(app.mobile.caps.relay && app.mobile.caps.device_safety && app.mobile.caps.safety_key);
    let mut bare = chat_app(json!([]));
    bare.set_mobile(&json!({"available": false}));
    assert_eq!(bare.mobile.caps, MobileCaps::default());
}

#[test]
fn no_card_when_capability_is_missing() {
    let mut app = chat_app(json!([]));
    let now = mobile::now_ms();
    app.on_event(
        events::MOBILE_SAFETY_KEY_REQUEST,
        request("r1", now + WAIT_MS),
    );
    assert!(app.mobile.safety_key().is_none() && !app.mobile.card_open());
}

#[test]
fn request_opens_card_and_resolved_closes_it_with_a_line() {
    let mut app = chat_app(json!([MOBILE_SAFETY_KEY]));
    let now = mobile::now_ms();
    app.on_event(
        events::MOBILE_SAFETY_KEY_REQUEST,
        request("r1", now + WAIT_MS),
    );
    app.on_event(
        events::MOBILE_SAFETY_KEY_REQUEST,
        request("r2", now + WAIT_MS),
    );
    assert_eq!(front(&app), Some("r1"));
    assert_eq!(app.mobile.safety_keys_waiting(), 1);
    assert!(app.transcript.blocks.is_empty());
    app.on_event(
        events::MOBILE_SAFETY_KEY_RESOLVED,
        json!({"request_id": "r1", "outcome": "accepted"}),
    );
    assert_eq!(front(&app), Some("r2"));
    assert!(
        matches!(last(&app), Some(Block::Notice(text)) if text == &line("tui:mobile.safetyKey.allowedElsewhere"))
    );
    app.on_event(
        events::MOBILE_SAFETY_KEY_RESOLVED,
        json!({"request_id": "r2", "outcome": "timeout"}),
    );
    assert!(app.mobile.safety_key().is_none());
    assert!(
        matches!(last(&app), Some(Block::Warn(text)) if text == &line("tui:mobile.safetyKey.timedOut"))
    );
}

#[test]
fn decide_false_closes_card_and_says_handled_elsewhere() {
    let mut app = chat_app(json!([MOBILE_SAFETY_KEY]));
    let now = mobile::now_ms();
    app.on_event(
        events::MOBILE_SAFETY_KEY_REQUEST,
        request("r1", now + WAIT_MS),
    );
    let Some(SafetyStep::Decide { prompt, allow }) = app
        .mobile
        .safety_key_press(KeyCode::Char('y'), now + LATER_MS)
    else {
        panic!("Y should decide once the card is armed");
    };
    assert!(allow && app.mobile.safety_key().is_none());
    app.finish_safety_decide(&prompt, allow, Ok(json!({"resolved": false})));
    assert!(
        matches!(last(&app), Some(Block::Notice(text)) if text == &line("tui:mobile.safetyKey.handledElsewhere"))
    );
    // 宿主随后的 resolved 不再写第二行。
    let before = app.transcript.blocks.len();
    app.on_event(
        events::MOBILE_SAFETY_KEY_RESOLVED,
        json!({"request_id": "r1", "outcome": "accepted"}),
    );
    assert_eq!(app.transcript.blocks.len(), before);
}

#[test]
fn decide_true_and_failures_write_a_line() {
    let mut app = chat_app(json!([MOBILE_SAFETY_KEY]));
    let now = mobile::now_ms();
    let prompt = SafetyKeyPrompt::parse(&request("r1", now + WAIT_MS), now).expect("prompt");
    app.finish_safety_decide(&prompt, false, Ok(json!({"resolved": true})));
    assert!(
        matches!(last(&app), Some(Block::Notice(text)) if text == &line("tui:mobile.safetyKey.rejected"))
    );
    app.finish_safety_decide(&prompt, true, Err(RemoteError::default()));
    assert!(matches!(last(&app), Some(Block::Warn(_))));
}

#[test]
fn overdue_cards_close_on_tick() {
    let mut app = chat_app(json!([MOBILE_SAFETY_KEY]));
    let now = mobile::now_ms();
    app.on_event(events::MOBILE_SAFETY_KEY_REQUEST, request("r1", now - 1));
    assert!(app.mobile.safety_key().is_some());
    assert!(!app.pair_prompt_tick());
    assert!(app.mobile.safety_key().is_none());
    assert!(
        matches!(last(&app), Some(Block::Warn(text)) if text == &line("tui:mobile.safetyKey.timedOut"))
    );
}
