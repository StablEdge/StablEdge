//! 批量作答：入参校验、部分成功、逐条回滚、每个目标一次提醒、暂缓规则。

use super::*;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_link::{self, NewLink};
use crate::storage::db::thread_question::{self as store, STATUS_ANSWERED, STATUS_PENDING};
use crate::thread_question::agent::{self, AskInput};
use crate::thread_question::constants::QUESTION_CARD_HANDOFF_MS;
use crate::thread_question::service::{self, NewQuestion};
use tempfile::{tempdir, TempDir};

const NOW: i64 = 2_000;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for id in ["m", "s"] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1, '{}', 0, 0, NULL)",
            [id],
        )
        .unwrap();
    }
    let link = NewLink {
        slave_thread_id: "s",
        master_thread_id: "m",
        sort_order: 0,
        created_at_ms: 0,
        cross_workspace: false,
    };
    thread_link::upsert(&conn, &link).unwrap();
    (dir, conn)
}

fn user_question(conn: &Connection) -> ThreadQuestion {
    let input = NewQuestion {
        master_thread_id: "m".to_owned(),
        title: "发不发？".to_owned(),
        body: "正文".to_owned(),
        options: vec!["发".to_owned(), "不发".to_owned()],
        ..NewQuestion::default()
    };
    service::add(conn, &input, NOW).unwrap().value
}

fn slave_question(conn: &Connection, card: Option<&str>) -> ThreadQuestion {
    let input = AskInput {
        title: "从对话的问题".to_owned(),
        body: "正文".to_owned(),
        via_card_id: card.map(str::to_owned),
        ..AskInput::default()
    };
    agent::ask(conn, "s", &input, NOW).unwrap().value
}

fn item(question: &ThreadQuestion, text: &str, handoff: bool) -> BatchAnswerItem {
    BatchAnswerItem {
        id: question.id.clone(),
        answer_text: text.to_owned(),
        answer_option: None,
        base_revision: question.revision,
        handoff,
    }
}

fn status(conn: &Connection, id: &str) -> (String, i64) {
    let row = store::get(conn, id).unwrap().unwrap();
    (row.status, row.revision)
}

#[test]
fn malformed_batches_are_rejected_whole() {
    let (_dir, conn) = setup();
    let q = user_question(&conn);
    let too_many: Vec<_> = (0..=QUESTION_BATCH_MAX)
        .map(|_| item(&q, "好", false))
        .collect();
    for items in [
        Vec::new(),
        too_many,
        vec![item(&q, "好", false), item(&q, "也好", false)],
    ] {
        let error = answer_batch(&conn, &items, NOW).unwrap_err();
        assert_eq!(error.code, codes::QUESTION_BATCH_INVALID);
    }
    assert_eq!(status(&conn, &q.id), (STATUS_PENDING.to_owned(), 0));
}

#[test]
fn partial_success_reports_each_failure_and_rolls_back_only_that_item() {
    let (_dir, conn) = setup();
    let (first, stale, bad_option, last) = (
        user_question(&conn),
        user_question(&conn),
        user_question(&conn),
        user_question(&conn),
    );
    let mut stale_item = item(&stale, "好", false);
    stale_item.base_revision += 1;
    let mut option_item = item(&bad_option, "", false);
    option_item.answer_option = Some("不在选项里".to_owned());
    let mut missing = item(&first, "好", false);
    missing.id = "tq_missing".to_owned();
    let items = [
        item(&first, "好", false),
        stale_item,
        missing,
        option_item,
        item(&last, "嗯", false),
    ];
    let applied = answer_batch(&conn, &items, NOW).unwrap();
    let results = &applied.value.result.results;
    let ids: Vec<&str> = results.iter().map(|r| r.id.as_str()).collect();
    let expected: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids, expected);
    let codes_seen: Vec<Option<&str>> = results.iter().map(|r| r.code.as_deref()).collect();
    assert_eq!(
        codes_seen,
        [
            None,
            Some(codes::QUESTION_STATE_CONFLICT),
            Some(codes::QUESTION_NOT_FOUND),
            Some(codes::QUESTION_BODY_INVALID),
            None
        ]
    );
    assert!(results[0].ok && results[4].ok && results[0].question.is_some());
    assert_eq!(status(&conn, &first.id), (STATUS_ANSWERED.to_owned(), 1));
    assert_eq!(status(&conn, &stale.id), (STATUS_PENDING.to_owned(), 0));
    assert_eq!(
        status(&conn, &bad_option.id),
        (STATUS_PENDING.to_owned(), 0)
    );
    // 两条成功、同一个回答目标：只提醒一次，变化事件按主对话合并成一条。
    assert_eq!(applied.inbox, vec!["m".to_owned()]);
    assert_eq!(applied.changed.len(), 1);
    assert_eq!(
        applied.changed[0].question_ids,
        vec![first.id.clone(), last.id.clone()]
    );
    assert!(applied.value.held.is_empty());
}

#[test]
fn only_card_questions_with_handoff_are_held() {
    let (_dir, conn) = setup();
    let held_card = slave_question(&conn, Some("card-1"));
    let free_card = slave_question(&conn, Some("card-2"));
    let plain = user_question(&conn);
    let items = [
        item(&held_card, "好", true),
        item(&free_card, "好", false),
        item(&plain, "好", true),
    ];
    let applied = answer_batch(&conn, &items, NOW).unwrap();
    assert!(applied.value.result.results.iter().all(|r| r.ok));
    let held: Vec<&str> = applied.value.held.iter().map(|q| q.id.as_str()).collect();
    assert_eq!(held, vec![held_card.id.as_str()]);
    let lease = store::get(&conn, &held_card.id)
        .unwrap()
        .unwrap()
        .lease_until_ms;
    assert_eq!(lease, Some(NOW + QUESTION_CARD_HANDOFF_MS));
    assert_eq!(
        store::get(&conn, &plain.id)
            .unwrap()
            .unwrap()
            .lease_until_ms,
        None
    );
    // 目标去重后排序：主对话 m 一次、从对话 s 一次（被暂缓的那条不触发提醒）。
    assert_eq!(applied.inbox, vec!["m".to_owned(), "s".to_owned()]);
}

#[test]
fn single_answer_keeps_holding_card_questions() {
    let (_dir, conn) = setup();
    let card = slave_question(&conn, Some("card-1"));
    let applied = service::answer(&conn, &card.id, "好", None, 0, NOW).unwrap();
    assert!(applied.inbox.is_empty());
    assert_eq!(applied.value.status, STATUS_ANSWERED);
    let lease = store::get(&conn, &card.id).unwrap().unwrap().lease_until_ms;
    assert_eq!(lease, Some(NOW + QUESTION_CARD_HANDOFF_MS));
}
