use std::sync::Arc;

use serde_json::{json, Value};

use crate::confirm_cards::{prepare, Refusal};
use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::turn_sink::TurnSink;

/// 专注自动轮次里模型发出的一张派任务确认卡（提问帧原样）。
fn confirm_frame() -> Value {
    json!({
        "type": "ask_user_question",
        "question_id": "Q-focus",
        "questions": [{
            "id": "d",
            "input_kind": "task_dispatch_confirm",
            "task_dispatch": { "title": "t" }
        }]
    })
}

/// 齐9：专注轮次由 [`super::run`] 交给 `turn::run_turn(conn, …)`，sink 就是发起专注的连接，
/// 所以帧照样经 `TurnSink::observe` 进 `confirm::observe`，确认卡登记在这条连接上；一轮收尾
/// （`released`）时清掉。这里按 `fire.rs` 同样的转换（`Arc<Connection>` → `Arc<dyn TurnSink>`）走一遍。
#[test]
fn focus_turn_registers_confirm_cards_on_its_connection() {
    let (conn, _rx) = Connection::detached();
    let sink: Arc<dyn TurnSink> = conn.clone();
    let stream_id = "focus-stream";
    sink.observe(stream_id, "thread-focus", &confirm_frame());
    let view = prepare(&conn.cards, "Q-focus", None).unwrap();
    assert_eq!(view["kind"], "task_dispatch");
    assert_eq!(view["card"]["title"], "t");
    sink.released(stream_id);
    assert_eq!(
        prepare(&conn.cards, "Q-focus", None),
        Err(Refusal::NotFound)
    );
}

#[test]
fn focus_capabilities_lead_with_terminal() {
    let list = super::super::capabilities();
    assert_eq!(list.first(), Some(&"focus.terminal"));
    let screen = list.contains(&"focus.screen") && list.contains(&"focus.window");
    assert_eq!(screen, cfg!(feature = "focus-screen"));
}
