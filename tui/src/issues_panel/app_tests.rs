//! 三块面板的 App 入口（支 7b）：老宿主只提示、连不上时面板照开并把出错写在顶上、推送只重拉
//! 开着且闲着的那块。

use std::sync::mpsc;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use super::super::tests::{host, THEME};
use super::super::IssuesOverlay;
use crate::app::{App, Overlay, Screen};
use crate::bridge::Fallback;
use crate::i18n::t;
use crate::protocol::issues::events;
use crate::sync_panels::SyncOverlay;

fn chat_app(capabilities: Value) -> App {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.host = host(capabilities);
    app
}

/// 开着的问题表面板。
fn questions(app: &mut App) -> &mut crate::questions_panel::QuestionsPanel {
    let Some(Overlay::SyncPanels(panel)) = app.overlay.as_mut() else {
        panic!("panel");
    };
    let SyncOverlay::Issues(overlay) = panel.as_mut() else {
        panic!("issues family");
    };
    let IssuesOverlay::Questions(questions) = overlay.as_mut() else {
        panic!("questions");
    };
    questions
}

#[test]
fn opening_without_a_connection_shows_the_error_in_the_panel() {
    let mut app = chat_app(json!(["issues.manage"]));
    app.issues_open();
    let Some(Overlay::SyncPanels(panel)) = app.overlay.take() else {
        panic!("panel");
    };
    assert!(panel.view(THEME.glyphs()).banner.is_some());
    app.sync_panels_key(panel, KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
    assert!(app.overlay.is_none());
}

#[test]
fn old_hosts_only_get_a_flash() {
    let mut app = chat_app(json!([]));
    app.issues_open();
    app.questions_open();
    // 派发白名单只有团队版有：Me 档停在 `/questions` 的那句。
    #[cfg(not(feature = "me"))]
    app.allowlist_open();
    #[cfg(not(feature = "me"))]
    let last = "tui:allowlist.unavailable";
    #[cfg(feature = "me")]
    let last = "tui:questions.unavailable";
    assert!(app.overlay.is_none());
    assert_eq!(
        app.flash.as_ref().map(|(text, _)| text.clone()),
        Some(t(last))
    );
}

#[test]
fn pushes_reload_only_the_idle_panel_they_belong_to() {
    let mut app = chat_app(json!(["questions.manage"]));
    app.questions_open();
    questions(&mut app).error = None;
    app.on_issues_push(events::ISSUES_CHANGED, &json!({"issue_id": "i1"}));
    assert!(
        questions(&mut app).error.is_none(),
        "other panel's push does not reload"
    );
    app.on_issues_push(
        events::QUESTIONS_CHANGED,
        &json!({"master_thread_id": "t1"}),
    );
    assert!(
        questions(&mut app).error.is_some(),
        "reloaded (offline, error on top)"
    );
    let panel = questions(&mut app);
    panel.error = None;
    panel.prompt = Some(crate::issues_panel::prompt::ask(
        "tui:questions.voidReason",
        crate::questions_panel::Edit::Void {
            id: "q1".into(),
            revision: 1,
        },
    ));
    app.on_issues_push(events::QUESTIONS_CHANGED, &Value::Null);
    assert!(
        questions(&mut app).error.is_none(),
        "typing is not interrupted"
    );
}
