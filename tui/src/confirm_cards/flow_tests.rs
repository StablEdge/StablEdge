//! 提问帧分流挂在 App 上：这里的 App 没有连接，调宿主的一步都会拿到「未连接」。

use std::sync::mpsc;

use super::*;
use crate::bridge::Fallback;
use crate::protocol::host_info::{self, HostInfo};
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

fn app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.host = HostInfo::parse(&json!({"host": {"capabilities": capabilities}}));
    app
}

fn dispatch_frame() -> Value {
    json!({
        "question_id": "Q1",
        "questions": [{"id": "q1", "input_kind": "task_dispatch_confirm", "question": "派给张三？"}],
    })
}

fn confirm_cards(app: &App) -> usize {
    app.prompts
        .iter()
        .filter(|p| matches!(p, Prompt::Confirm(_)))
        .count()
}

#[test]
fn without_capability_falls_back_to_the_preset_answer() {
    let mut app = app(json!([]));
    let frame = dispatch_frame();
    let questions = frame["questions"].as_array().cloned().unwrap_or_default();
    let preset = app.route_questions(&frame, &questions);
    assert_eq!(confirm_cards(&app), 0);
    let preset = preset.expect("照旧建提问卡（代答）");
    assert!(preset[0].is_some(), "这道题代答，不留给人");
}

#[test]
fn prepare_failing_for_every_question_falls_back_too() {
    let caps = json!([
        host_info::QUESTION_CONFIRM,
        host_info::QUESTION_CONFIRM_TASK_DISPATCH,
        host_info::QUESTION_CONFIRM_TASK_ACTION,
    ]);
    let mut app = app(caps);
    let frame = dispatch_frame();
    let questions = frame["questions"].as_array().cloned().unwrap_or_default();
    assert!(!app.open_confirm_cards("Q1", &questions));
    assert_eq!(confirm_cards(&app), 0);
    assert!(app.route_questions(&frame, &questions).is_some());
}

#[test]
fn share_card_on_an_old_host_keeps_the_preset_answer() {
    let caps = json!([
        host_info::QUESTION_CONFIRM,
        host_info::QUESTION_CONFIRM_TASK_DISPATCH,
    ]);
    let mut app = app(caps);
    let frame = json!({
        "question_id": "Q2",
        "questions": [{"id": "q1", "input_kind": "share_confirm", "question": "转给张三？"}],
    });
    let questions = frame["questions"].as_array().cloned().unwrap_or_default();
    let preset = app.route_questions(&frame, &questions).expect("照旧代答");
    assert_eq!(confirm_cards(&app), 0);
    assert!(
        preset[0].is_some(),
        "没列 question.confirm.share：照旧提示到图形版"
    );
}

#[test]
fn confirm_without_connection_keeps_the_card_with_an_error() {
    let mut app = app(json!([]));
    let view = json!({
        "question_id": "Q1", "sub_id": "q1", "kind": "task_action", "state": "open",
        "card": {"action": "accept", "preview": {"title": "周报"}},
    });
    let View::Open(card) = ConfirmCard::from_view(&view) else {
        panic!("应当开着");
    };
    app.prompts.push_back(Prompt::Confirm(card));
    let enter = KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE);
    assert!(app.confirm_key(enter), "按钮行 Enter 发确认");
    let Some(Prompt::Confirm(card)) = app.prompts.front() else {
        panic!("连不上时卡留着");
    };
    assert!(!card.busy && card.error.is_some());
}
