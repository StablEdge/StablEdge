use super::*;
use crate::storage::db::open_user_db;
use crate::storage::db::peer_message::{self, PeerMessageRow};
use crate::storage::db::thread_link::{self, NewLink};
use crate::storage::db::thread_question::STATUS_VOID;
use crate::thread_question::constants::{SOURCE_KIND_MASTER_AGENT, SOURCE_KIND_SLAVE_AGENT};
use crate::thread_question::routes::{ask_input, QuestionAskRequest};
use tempfile::{tempdir, TempDir};

pub(super) const NOW: i64 = 1_000_000;

pub(super) fn link(conn: &Connection, slave: &str, master: &str) {
    let link = NewLink {
        slave_thread_id: slave,
        master_thread_id: master,
        sort_order: 0,
        created_at_ms: 0,
        cross_workspace: false,
    };
    thread_link::upsert(conn, &link).unwrap();
}

fn peer_to(conn: &Connection, to: &str) {
    let row = PeerMessageRow {
        id: format!("pm_{to}"),
        chain_id: "chain".to_owned(),
        from_thread_id: "none".to_owned(),
        from_title: "none".to_owned(),
        from_workspace_uuid: None,
        to_thread_id: to.to_owned(),
        in_reply_to: None,
        hop: 0,
        body: "hi".to_owned(),
        status: peer_message::STATUS_DELIVERED.to_owned(),
        claim_id: None,
        lease_until_ms: None,
        replied_at_ms: None,
        created_at_ms: 0,
    };
    peer_message::insert(conn, &row).unwrap();
}

/// 未隐藏、挂在 m2 下的子代理线程：只凭 id 前缀就不适用。
pub(super) const SUBAGENT: &str = "subagent-w1";

/// m 是主对话、s 是它的从对话；p 只收到过 peer 来信（不适用）；none 两者都不是；
/// hidden 是隐藏的从对话；[`SUBAGENT`] 是子代理线程。
pub(super) fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden) in [
        ("m", 0),
        ("s", 0),
        ("p", 0),
        ("none", 0),
        ("hidden", 1),
        ("m2", 0),
        ("s2", 0),
        (SUBAGENT, 0),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1 || ' 标题', '{}', 0, ?2, NULL)",
            rusqlite::params![id, hidden],
        )
        .unwrap();
    }
    link(&conn, "s", "m");
    link(&conn, "hidden", "m");
    link(&conn, "s2", "m2");
    link(&conn, SUBAGENT, "m2");
    peer_to(&conn, "p");
    (dir, conn)
}

pub(super) fn input(turn: &str) -> AskInput {
    AskInput {
        title: "发版吗？".to_owned(),
        body: "背景".to_owned(),
        options: vec!["是".to_owned(), "否".to_owned()],
        turn_id: turn.to_owned(),
        message_id: Some("seg-1".to_owned()),
        seq_no: Some(3),
        via_card_id: None,
    }
}

pub(super) fn ask_ok(conn: &Connection, caller: &str, turn: &str) -> ThreadQuestion {
    ask(conn, caller, &input(turn), NOW).unwrap().value
}

pub(super) fn code<T: std::fmt::Debug>(result: AgentResult<T>) -> &'static str {
    result.unwrap_err().code
}

#[test]
fn master_slave_placement_and_peer_only_thread_is_rejected() {
    let (_dir, conn) = setup();
    let from_master = ask_ok(&conn, "m", "t1");
    assert_eq!(from_master.master_thread_id, "m");
    assert_eq!(from_master.source_kind, SOURCE_KIND_MASTER_AGENT);
    assert_eq!(
        (
            from_master.source_thread_id.as_str(),
            from_master.answer_to_thread_id.as_str()
        ),
        ("m", "m")
    );
    assert_eq!(from_master.source_turn_id, "t1");
    assert_eq!(from_master.source_message_id.as_deref(), Some("seg-1"));
    assert_eq!(from_master.source_seq_no, Some(3));
    assert_eq!(from_master.source_title.as_deref(), Some("m 标题"));

    let from_slave = ask_ok(&conn, "s", "t2");
    assert_eq!(from_slave.master_thread_id, "m");
    assert_eq!(from_slave.source_kind, SOURCE_KIND_SLAVE_AGENT);
    assert_eq!(
        (
            from_slave.source_thread_id.as_str(),
            from_slave.answer_to_thread_id.as_str()
        ),
        ("s", "s")
    );
    assert_eq!(from_slave.source_title.as_deref(), Some("s 标题"));
    assert_eq!(from_slave.no, 2, "同一组连续编号");

    // 只收过 peer 来信的普通对话不再自成一组。
    assert_eq!(
        code(ask(&conn, "p", &input("t3"), NOW)),
        codes::QUESTION_NOT_ELIGIBLE
    );
    assert!(store::list(&conn, "p", None).unwrap().is_empty());
}

#[test]
fn ineligible_or_unknown_callers_are_rejected() {
    let (_dir, conn) = setup();
    for caller in ["none", "hidden", "gone", "p", SUBAGENT] {
        assert_eq!(
            code(ask(&conn, caller, &input("t"), NOW)),
            codes::QUESTION_NOT_ELIGIBLE,
            "{caller}"
        );
        assert_eq!(
            code(list(&conn, caller, None)),
            codes::QUESTION_NOT_ELIGIBLE,
            "{caller}"
        );
        assert_eq!(
            code(resolve(&conn, caller, "tq_x", "r", NOW)),
            codes::QUESTION_NOT_ELIGIBLE,
            "{caller}"
        );
    }
    assert_eq!(
        code(ask(&conn, " ", &input("t"), NOW)),
        codes::QUESTION_ARGUMENT_INVALID
    );
}

#[test]
fn forged_thread_fields_in_the_body_are_ignored() {
    let (_dir, conn) = setup();
    let request: QuestionAskRequest = serde_json::from_value(serde_json::json!({
        "from_thread_id": "s",
        "title": "问",
        "master_thread_id": "m2",
        "answer_to_thread_id": "m2",
        "source_thread_id": "m2",
        "thread_id": "m2",
        "source_kind": "user",
    }))
    .unwrap();
    let asked = ask(&conn, &request.from_thread_id, &ask_input(&request), NOW)
        .unwrap()
        .value;
    assert_eq!(asked.master_thread_id, "m");
    assert_eq!(asked.source_thread_id, "s");
    assert_eq!(asked.answer_to_thread_id, "s");
    assert_eq!(asked.source_kind, SOURCE_KIND_SLAVE_AGENT);
    assert_eq!(asked.source_turn_id, "", "取不到轮次时留空，不报错");
}

#[test]
fn resolve_only_own_undelivered_agent_questions() {
    let (_dir, conn) = setup();
    let mine = ask_ok(&conn, "s", "t1");
    let theirs = ask_ok(&conn, "m", "t1");
    assert_eq!(
        code(resolve(&conn, "s", &theirs.id, "不需要", NOW)),
        codes::QUESTION_NOT_OWNER
    );
    assert_eq!(
        code(resolve(&conn, "s", "tq_missing", "x", NOW)),
        codes::QUESTION_NOT_FOUND
    );
    assert_eq!(
        code(resolve(&conn, "s", &mine.id, " ", NOW)),
        codes::QUESTION_BODY_INVALID
    );
    let closed = resolve(&conn, "s", &mine.id, "已自行解决", NOW)
        .unwrap()
        .value;
    assert_eq!(closed.status, STATUS_VOID);
    assert_eq!(closed.void_by.as_deref(), Some(VOID_BY_SOURCE));
    assert_eq!(
        code(resolve(&conn, "s", &mine.id, "again", NOW)),
        codes::QUESTION_STATE_CONFLICT
    );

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
    assert_eq!(
        code(resolve(&conn, "m", &user_q.id, "x", NOW)),
        codes::QUESTION_NOT_OWNER
    );
}

#[test]
fn per_turn_limit_counts_by_turn_or_time_window() {
    let (_dir, conn) = setup();
    for _ in 0..QUESTION_TURN_ASK_MAX {
        ask_ok(&conn, "s", "turn-a");
    }
    let refused = ask(&conn, "s", &input("turn-a"), NOW).unwrap_err();
    assert_eq!(refused.code, codes::QUESTION_TURN_LIMIT);
    assert!(refused
        .message
        .contains("handle the existing questions first"));
    ask_ok(&conn, "s", "turn-b");
    ask_ok(&conn, "m", "turn-a");

    for _ in 0..QUESTION_TURN_ASK_MAX {
        ask(&conn, "s2", &input(""), NOW).unwrap();
    }
    assert_eq!(
        code(ask(&conn, "s2", &input(""), NOW)),
        codes::QUESTION_TURN_LIMIT
    );
    assert!(ask(&conn, "s2", &input(""), NOW + QUESTION_TURN_WINDOW_MS + 1).is_ok());
}

#[test]
fn group_open_limit_counts_pending_questions_of_the_whole_group() {
    let (_dir, conn) = setup();
    let first = ask_ok(&conn, "m", "t0");
    for i in 1..QUESTION_GROUP_OPEN_MAX {
        let caller = if i % 2 == 0 { "m" } else { "s" };
        ask_ok(&conn, caller, &format!("t{i}"));
    }
    let refused = ask(&conn, "s", &input("fresh"), NOW).unwrap_err();
    assert_eq!(refused.code, codes::QUESTION_GROUP_OPEN_LIMIT);
    assert!(refused
        .message
        .contains("handle the existing questions first"));
    assert!(
        ask(&conn, "s2", &input("fresh"), NOW).is_ok(),
        "别的组不受影响"
    );
    service::answer(&conn, &first.id, "答", None, 0, NOW).unwrap();
    assert!(ask(&conn, "s", &input("fresh"), NOW).is_ok());
}

#[test]
fn list_covers_the_group_and_filters_by_status() {
    let (_dir, conn) = setup();
    let a = ask_ok(&conn, "m", "t1");
    let b = ask_ok(&conn, "s", "t1");
    ask_ok(&conn, "s2", "t1");
    service::answer(&conn, &a.id, "下周发", Some("是"), 0, NOW).unwrap();

    let (master, open) = list(&conn, "s", None).unwrap();
    assert_eq!(master, "m");
    let ids: Vec<&str> = open.iter().map(|q| q.id.as_str()).collect();
    assert_eq!(ids, [b.id.as_str()]);
    assert_eq!(open[0].source_thread_id, "s");
    assert_eq!(open[0].source_title.as_deref(), Some("s 标题"));
    assert_eq!(open[0].answer, None);

    let (_, answered) = list(&conn, "m", Some(LIST_STATUS_ANSWERED)).unwrap();
    assert_eq!(answered.len(), 1);
    assert_eq!(answered[0].answer.as_deref(), Some("是 / 下周发"));
    let (_, all) = list(&conn, "s", Some(LIST_STATUS_ALL)).unwrap();
    assert_eq!(all.iter().map(|q| q.no).collect::<Vec<_>>(), [1, 2]);
    let (_, delivered) = list(&conn, "s", Some(LIST_STATUS_DELIVERED)).unwrap();
    assert!(delivered.is_empty());
    assert_eq!(
        code(list(&conn, "p", Some(LIST_STATUS_ALL))),
        codes::QUESTION_NOT_ELIGIBLE,
        "只收过来信的对话没有自己的组"
    );
    assert_eq!(
        code(list(&conn, "m", Some("void"))),
        codes::QUESTION_ARGUMENT_INVALID
    );
}

#[test]
fn answer_summary_is_truncated() {
    let (_dir, conn) = setup();
    let q = ask_ok(&conn, "m", "t1");
    let long = "答".repeat(QUESTION_ANSWER_SUMMARY_MAX_CHARS * 2);
    service::answer(&conn, &q.id, &long, None, 0, NOW).unwrap();
    let (_, items) = list(&conn, "m", Some(LIST_STATUS_ALL)).unwrap();
    let summary = items[0].answer.as_deref().unwrap();
    assert_eq!(summary.chars().count(), QUESTION_ANSWER_SUMMARY_MAX_CHARS);
}
