//! `/questions`（支 7b）：卡片镜像不列、编号选选项、答时带版本号、作废先写原因再确认。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::*;
use crate::sync_panels::Then;

fn called(action: Action) -> (&'static str, Value) {
    match action {
        Action::Call(request) => {
            assert_eq!(request.then, Then::Reload);
            (request.method, request.params)
        }
        _ => panic!("expected a call"),
    }
}

fn typed(panel: &mut QuestionsPanel, text: &str) {
    for c in text.chars() {
        assert!(matches!(panel.key(KeyCode::Char(c)), Action::Stay));
    }
}

fn panel() -> QuestionsPanel {
    let mut panel = QuestionsPanel::new();
    let items = json!({"count": 2, "items": [
        {"question": {"id": "card", "title": "C", "card_kind": "share_confirm", "revision": 1},
         "master_title": "M"},
        {"question": {"id": "q1", "title": "Q", "body": "B", "options": ["yes", "no"],
                      "revision": 4, "card_kind": null},
         "master_title": "M", "source_thread_title": "S"},
    ]});
    panel.fill(Ok(items));
    panel
}

#[test]
fn numbers_pick_options_and_other_text_is_free() {
    let options = vec!["yes".to_owned(), "no".to_owned()];
    assert_eq!(
        answer_of(" 2 ", &options),
        Some(("no".into(), Some("no".into())))
    );
    assert_eq!(
        answer_of("3", &options),
        Some(("3".into(), None)),
        "out of range is a free answer"
    );
    assert_eq!(answer_of("0", &options), Some(("0".into(), None)));
    assert_eq!(answer_of("maybe", &options), Some(("maybe".into(), None)));
    assert_eq!(answer_of("  ", &options), None);
}

#[test]
fn card_mirrors_are_not_listed() {
    let panel = panel();
    assert_eq!(panel.items.len(), 1);
    let id = panel.current().map(|question| s(question, q::ID));
    assert_eq!(id, Some("q1"));
}

#[test]
fn answers_carry_the_option_and_the_seen_revision() {
    let mut panel = panel();
    panel.key(KeyCode::Enter);
    typed(&mut panel, "1");
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::QUESTIONS_ANSWER);
    assert_eq!(
        params,
        json!({"id": "q1", "answer_text": "yes", "answer_option": "yes", "base_revision": 4})
    );
    panel.key(KeyCode::Char('a'));
    typed(&mut panel, "later");
    let (_, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(
        params,
        json!({"id": "q1", "answer_text": "later", "base_revision": 4})
    );
}

#[test]
fn void_needs_a_reason_then_a_confirm() {
    let mut panel = panel();
    panel.key(KeyCode::Char('v'));
    assert!(
        matches!(panel.key(KeyCode::Enter), Action::Stay),
        "empty reason is not sent"
    );
    assert!(panel.prompt.is_none());
    panel.key(KeyCode::Char('v'));
    typed(&mut panel, "gone");
    assert!(
        matches!(panel.key(KeyCode::Enter), Action::Stay),
        "still needs confirm"
    );
    let (method, params) = called(panel.key(KeyCode::Enter));
    assert_eq!(method, m::QUESTIONS_VOID);
    assert_eq!(
        params,
        json!({"id": "q1", "reason": "gone", "base_revision": 4, "confirm": true})
    );
}

#[test]
fn conflicts_get_their_own_text() {
    let conflict = RemoteError {
        code: QUESTION_STATE_CONFLICT.to_owned(),
        ..RemoteError::default()
    };
    assert_eq!(conflict_text(&conflict), Some(t("tui:questions.conflict")));
    assert_eq!(conflict_text(&RemoteError::default()), None);
}
