use super::*;
use crate::commands::core_host::fake::FakeHost;
use crate::commands::scope_guard::SCOPE_STALE;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_link::{self, NewLink};
use crate::thread_question::codes;
use crate::thread_question::service::NewQuestion;

const MASTER: &str = "m";
const SLAVE: &str = "s";
const NOW: i64 = 1_000;

/// 建一对主从对话并在主对话上记一个带选项的问题，返回问题。
fn seed(host: &FakeHost) -> ThreadQuestion {
    let conn = open_user_db(host.root()).expect("user db");
    for id in [MASTER, SLAVE] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1, '{}', 0, 0, NULL)",
            rusqlite::params![id],
        )
        .expect("thread");
    }
    let link = NewLink {
        slave_thread_id: SLAVE,
        master_thread_id: MASTER,
        sort_order: 0,
        created_at_ms: 0,
        cross_workspace: false,
    };
    thread_link::upsert(&conn, &link).expect("link");
    let input = NewQuestion {
        master_thread_id: MASTER.to_owned(),
        title: "q".to_owned(),
        body: "b".to_owned(),
        options: vec!["yes".to_owned(), "no".to_owned()],
        source_turn_id: String::new(),
        ..NewQuestion::default()
    };
    service::add(&conn, &input, NOW).expect("add").value
}

#[test]
fn only_store_failures_are_retryable() {
    let store = command_err(QuestionError::new(QUESTION_STORE_FAILED, "busy"));
    assert!(store.retryable);
    let conflict = command_err(QuestionError::new(codes::QUESTION_STATE_CONFLICT, "x"));
    assert!(!conflict.retryable);
    assert_eq!(conflict.code, codes::QUESTION_STATE_CONFLICT);
}

#[tokio::test]
async fn answer_with_option_and_list_reflects_it() {
    let host = FakeHost::new();
    let question = seed(&host);
    let pending = pending_all(&host).await.expect("pending");
    assert_eq!(pending.count, 1);
    let input = QuestionAnswerInput {
        id: question.id.clone(),
        answer_text: String::new(),
        answer_option: Some("yes".to_owned()),
        base_revision: question.revision,
    };
    let answered = answer(&host, &host.token(), input).await.expect("answer");
    assert_eq!(answered.answer_option.as_deref(), Some("yes"));
    let listed = list(&host, MASTER.to_owned(), None).await.expect("list");
    assert_eq!(listed.pending_count, 0);
    assert_eq!(pending_all(&host).await.expect("pending").count, 0);
}

#[tokio::test]
async fn void_with_stale_token_is_rejected_and_question_stays_pending() {
    let host = FakeHost::new();
    let question = seed(&host);
    let input = QuestionVoidInput {
        id: question.id.clone(),
        reason: "r".to_owned(),
        base_revision: question.revision,
    };
    let result = void(&host, &host.stale_token(), input).await;
    assert_eq!(
        result.map(|q| q.id).map_err(|e| e.code),
        Err(SCOPE_STALE.to_string())
    );
    assert_eq!(pending_all(&host).await.expect("pending").count, 1);
}

#[tokio::test]
async fn answer_with_wrong_revision_reports_conflict() {
    let host = FakeHost::new();
    let question = seed(&host);
    let input = QuestionAnswerInput {
        id: question.id,
        answer_text: "text".to_owned(),
        answer_option: None,
        base_revision: question.revision + 1,
    };
    let result = answer(&host, &host.token(), input).await;
    assert_eq!(
        result.map(|q| q.id).map_err(|e| e.code),
        Err(codes::QUESTION_STATE_CONFLICT.to_string())
    );
}
