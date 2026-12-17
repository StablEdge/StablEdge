//! ask_user 提问卡镜像：`via_card_id` 记录、卡上作答直接送达、表里作答暂缓认领、
//! 入表不受限流（用户 11-22 定）、只受总上限且超限不让卡失败。

use super::tests::{input, setup, NOW};
use super::*;
use crate::thread_question::constants::{
    QUESTION_CARD_HANDOFF_MS, QUESTION_PENDING_MAX, SOURCE_KIND_AGENT_CARD,
};
use crate::thread_question::routes::asked_json;

fn card_input(turn: &str, card: &str) -> AskInput {
    AskInput {
        via_card_id: Some(card.to_owned()),
        ..input(turn)
    }
}

fn card_answer(card: &str, text: &str, option: Option<&str>) -> CardAnswer {
    CardAnswer {
        via_card_id: card.to_owned(),
        answer_text: text.to_owned(),
        answer_option: option.map(str::to_owned),
    }
}

fn via_of(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT via_peer_message_id FROM thread_question WHERE id = ?1",
        [id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn card_question_is_recorded_once_with_its_card_id() {
    let (_dir, conn) = setup();
    let first = ask(&conn, "s", &card_input("t1", "card-1"), NOW)
        .unwrap()
        .value;
    assert_eq!(first.source_kind, SOURCE_KIND_AGENT_CARD);
    assert_eq!(first.master_thread_id, "m");
    assert_eq!(first.answer_to_thread_id, "s");
    assert_eq!(via_of(&conn, &first.id).as_deref(), Some("card-1"));

    let again = ask(&conn, "s", &card_input("t1", "card-1"), NOW).unwrap();
    assert_eq!(again.value.id, first.id, "同一张卡重复记返回已有的那条");
    assert!(again.changed.is_empty());

    let plain = ask(&conn, "s", &card_input("t1", "  "), NOW).unwrap().value;
    assert_eq!(
        plain.source_kind,
        crate::thread_question::constants::SOURCE_KIND_SLAVE_AGENT
    );
    assert_eq!(via_of(&conn, &plain.id), None);
    assert!(resolve(&conn, "s", &first.id, "卡片已作废", NOW).is_ok());
}

#[test]
fn dto_exposes_the_card_id_only_for_card_questions() {
    let (_dir, conn) = setup();
    let card = ask(&conn, "s", &card_input("t1", "card-1"), NOW)
        .unwrap()
        .value;
    assert_eq!(card.via_card_id.as_deref(), Some("card-1"));
    let reloaded = ThreadQuestion::from(store::get(&conn, &card.id).unwrap().unwrap());
    assert_eq!(reloaded.via_card_id.as_deref(), Some("card-1"));
    let listed = service::list(&conn, "m", None).unwrap().questions;
    assert_eq!(listed[0].via_card_id.as_deref(), Some("card-1"));

    let plain = ask(&conn, "s", &input("t2"), NOW).unwrap().value;
    assert_eq!(plain.via_card_id, None);
    // 同一列将来存 peer 消息 id 时（非 agent_card），不外露。
    conn.execute(
        "UPDATE thread_question SET via_peer_message_id = 'pm_secret' WHERE id = ?1",
        [&plain.id],
    )
    .unwrap();
    let leaked = ThreadQuestion::from(store::get(&conn, &plain.id).unwrap().unwrap());
    assert_eq!(leaked.via_card_id, None);
    let user_q = service::add(
        &conn,
        &NewQuestion {
            master_thread_id: "m".to_owned(),
            title: "用户记的".to_owned(),
            ..NewQuestion::default()
        },
        NOW,
    )
    .unwrap()
    .value;
    assert_eq!(user_q.via_card_id, None);
}

#[test]
fn card_answer_marks_the_question_delivered_without_claim() {
    let (_dir, conn) = setup();
    let q = ask(&conn, "s", &card_input("t1", "card-1"), NOW)
        .unwrap()
        .value;
    let applied = card_answered(
        &conn,
        "s",
        &card_answer("card-1", "多选 A、B", None),
        NOW + 5,
    )
    .unwrap();
    assert_eq!(applied.value.len(), 1);
    assert!(applied.inbox.is_empty());
    assert_eq!(applied.changed[0].master_thread_id, "m");
    let done = &applied.value[0];
    assert_eq!(done.id, q.id);
    assert_eq!(done.status, STATUS_DELIVERED);
    assert_eq!(
        done.answer_text.as_deref(),
        Some("多选 A、B"),
        "卡片答案不按选项校验"
    );
    assert_eq!(done.delivered_at_ms, Some(NOW + 5));
    assert!(service::claim(&conn, "s", NOW + 10).unwrap().is_none());

    let again = card_answered(&conn, "s", &card_answer("card-1", "x", None), NOW).unwrap();
    assert!(again.value.is_empty(), "已送达的不再改");
    let unknown = card_answered(&conn, "s", &card_answer("nope", "x", None), NOW).unwrap();
    assert!(unknown.value.is_empty() && unknown.changed.is_empty());
    let other = ask(&conn, "m", &card_input("t2", "card-2"), NOW)
        .unwrap()
        .value;
    let foreign = card_answered(&conn, "s", &card_answer("card-2", "x", None), NOW).unwrap();
    assert!(foreign.value.is_empty(), "只认调用对话自己的卡");
    assert_eq!(
        store::get(&conn, &other.id).unwrap().unwrap().status,
        STATUS_PENDING
    );
    assert_eq!(
        card_answered(&conn, "s", &card_answer(" ", "x", None), NOW)
            .unwrap_err()
            .code,
        codes::QUESTION_ARGUMENT_INVALID
    );
}

/// 前端 `thread_question_card_settled` 不带调用对话（`caller = ""`）：按卡 id 命中任一对话的卡，
/// 重复回写只生效一次。
#[test]
fn frontend_settle_hits_any_card_and_applies_once() {
    let (_dir, conn) = setup();
    let q = ask(&conn, "s", &card_input("t1", "card-1"), NOW)
        .unwrap()
        .value;
    let first = card_answered(
        &conn,
        "",
        &card_answer("card-1", "选 A", Some("A")),
        NOW + 5,
    )
    .unwrap();
    assert_eq!(first.value.len(), 1, "不限调用对话，命中从对话的卡");
    assert_eq!(first.value[0].id, q.id);
    assert_eq!(first.value[0].status, STATUS_DELIVERED);
    assert_eq!(first.changed[0].master_thread_id, "m");

    let again = card_answered(&conn, "", &card_answer("card-1", "改答", None), NOW + 6).unwrap();
    assert!(again.value.is_empty() && again.changed.is_empty());
    let row = ThreadQuestion::from(store::get(&conn, &q.id).unwrap().unwrap());
    assert_eq!(row.status, STATUS_DELIVERED);
    assert_eq!(
        (row.answer_text.as_deref(), row.answer_option.as_deref()),
        (Some("选 A"), Some("A")),
        "第二次回写不改已送达的答案"
    );
}

/// 前端回写与 sidecar `card_answered` 同时到达：两条连接各开 IMMEDIATE 事务，恰好一方生效。
#[test]
fn frontend_and_sidecar_settle_race_applies_once() {
    let (dir, conn) = setup();
    let q = ask(&conn, "s", &card_input("t1", "card-1"), NOW)
        .unwrap()
        .value;
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let handles: Vec<_> = ["", "s"]
        .into_iter()
        .map(|caller| {
            let path = dir.path().to_path_buf();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let conn = crate::storage::db::open_user_db(&path).unwrap();
                barrier.wait();
                card_answered(&conn, caller, &card_answer("card-1", "选 A", None), NOW + 5)
                    .map(|applied| applied.value.len())
            })
        })
        .collect();
    let applied: Vec<usize> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap().unwrap())
        .collect();
    assert_eq!(applied.iter().sum::<usize>(), 1, "两路只有一方标为已送达");
    let row = ThreadQuestion::from(store::get(&conn, &q.id).unwrap().unwrap());
    assert_eq!(row.status, STATUS_DELIVERED);
}

#[test]
fn table_answer_on_a_card_question_waits_for_the_card_before_claim() {
    let (_dir, conn) = setup();
    let q = ask(&conn, "s", &card_input("t1", "card-1"), NOW)
        .unwrap()
        .value;
    let answered = service::answer(&conn, &q.id, "表里答", Some("是"), 0, NOW).unwrap();
    assert!(answered.inbox.is_empty(), "暂缓期内不提醒回传");
    assert!(service::claim(&conn, "s", NOW + 1).unwrap().is_none());
    let late = service::claim(&conn, "s", NOW + QUESTION_CARD_HANDOFF_MS).unwrap();
    assert_eq!(late.unwrap().questions[0].id, q.id, "卡片没收下就照常回传");

    let (_dir2, conn2) = setup();
    let q2 = ask(&conn2, "s", &card_input("t1", "card-9"), NOW)
        .unwrap()
        .value;
    service::answer(&conn2, &q2.id, "表里答", Some("是"), 0, NOW).unwrap();
    let handed = card_answered(&conn2, "s", &card_answer("card-9", "", None), NOW + 2).unwrap();
    let done = &handed.value[0];
    assert_eq!(done.status, STATUS_DELIVERED);
    assert_eq!(
        (done.answer_text.as_deref(), done.answer_option.as_deref()),
        (Some("表里答"), Some("是")),
        "卡片没带答案时保留表里写的"
    );
    assert!(service::claim(&conn2, "s", NOW + QUESTION_CARD_HANDOFF_MS)
        .unwrap()
        .is_none());
}

/// 规格变更：用户 11-22 14:1x 定 ask_user 卡入表不受限流（推翻 Q1=A 限流部分），不是放宽测试。
/// 本轮满 3 条、组内待答满 8 条时卡仍入表（`recorded == true`）；question_ask 自己的限流不变，
/// 卡片照旧计入它的名额。
#[test]
fn limits_count_cards_but_do_not_fail_the_card() {
    let (_dir, conn) = setup();
    for i in 0..QUESTION_TURN_ASK_MAX {
        ask(&conn, "s", &card_input("t1", &format!("c{i}")), NOW).unwrap();
    }
    let plain = ask(&conn, "s", &input("t1"), NOW).map(|a| a.value);
    let body = asked_json(&plain, false);
    assert_eq!(body["ok"], false);
    assert_eq!(body["error"]["code"], codes::QUESTION_TURN_LIMIT);
    for i in QUESTION_TURN_ASK_MAX..QUESTION_GROUP_OPEN_MAX {
        ask(&conn, "s", &card_input("t1", &format!("c{i}")), NOW).unwrap();
    }
    let over = ask(&conn, "s", &card_input("t1", "c-over"), NOW).map(|a| a.value);
    let body = asked_json(&over, true);
    assert_eq!(body["ok"], true);
    assert_eq!(body["recorded"], true, "满 8 条时卡仍入表");
    let plain = ask(&conn, "s", &input("t2"), NOW).map(|a| a.value);
    let body = asked_json(&plain, false);
    assert_eq!(body["ok"], false);
    assert_eq!(body["error"]["code"], codes::QUESTION_GROUP_OPEN_LIMIT);

    let ineligible = ask(&conn, "none", &card_input("t1", "c-x"), NOW).map(|a| a.value);
    let body = asked_json(&ineligible, true);
    assert_eq!(body["ok"], false, "不适用照常报错，sidecar 据此跳过");
    assert_eq!(body["error"]["code"], codes::QUESTION_NOT_ELIGIBLE);
}

/// 总上限兜底：一组待答满 [`QUESTION_PENDING_MAX`] 条后提问卡不再入表（卡照常弹，`recorded: false`），
/// 主从对话共用这一组的名额；送达一条腾出名额后又能入表。
#[test]
fn cards_stop_recording_at_the_pending_max() {
    let (_dir, conn) = setup();
    for i in 0..QUESTION_PENDING_MAX {
        ask(&conn, "s", &card_input("t1", &format!("c{i}")), NOW).unwrap();
    }
    let full = ask(&conn, "s", &card_input("t1", "c-over"), NOW).map(|a| a.value);
    let body = asked_json(&full, true);
    assert_eq!(body["ok"], true);
    assert_eq!(body["recorded"], false);
    assert_eq!(body["code"], codes::QUESTION_PENDING_LIMIT);
    let from_master = ask(&conn, "m", &card_input("t2", "c-m"), NOW).map(|a| a.value);
    assert_eq!(asked_json(&from_master, true)["recorded"], false);
    let max = i64::try_from(QUESTION_PENDING_MAX).unwrap();
    assert_eq!(store::count_pending(&conn, "m").unwrap(), max, "表不再增长");

    card_answered(&conn, "s", &card_answer("c0", "好", None), NOW + 1).unwrap();
    let freed = ask(&conn, "s", &card_input("t1", "c-over"), NOW + 2).map(|a| a.value);
    assert_eq!(asked_json(&freed, true)["recorded"], true);
}
