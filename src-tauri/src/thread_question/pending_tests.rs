//! 待答汇总：空表、跨主对话分区汇总与排序、只列 pending、隐藏主对话不列、带对话标题、
//! 没在 thread_link 里当主对话的组（历史上自成一组的来信对话、从对话自己名下的旧记录）不列。

use super::pending_all;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_link::{self, NewLink};
use crate::storage::db::thread_question::{
    insert, QuestionRow, STATUS_ANSWERED, STATUS_PENDING, STATUS_VOID,
};
use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

const EARLY: i64 = 1_000;
const MIDDLE: i64 = 2_000;
const LATE: i64 = 3_000;
const MASTER_A: &str = "master-a";
const MASTER_B: &str = "master-b";
const SLAVE_A: &str = "slave-a";
const HIDDEN: &str = "master-hidden";
const GONE: &str = "deleted-slave";
const SLAVE_B: &str = "slave-b";
/// 只收发过 peer 消息、没有关联的普通对话；名下有历史上「自成一组」的记录。
const SOLO: &str = "solo";

fn link(conn: &Connection, slave: &str, master: &str) {
    let link = NewLink {
        slave_thread_id: slave,
        master_thread_id: master,
        sort_order: 0,
        created_at_ms: 0,
        cross_workspace: false,
    };
    thread_link::upsert(conn, &link).unwrap();
}

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden) in [
        (MASTER_A, 0),
        (MASTER_B, 0),
        (SLAVE_A, 0),
        (SLAVE_B, 0),
        (HIDDEN, 1),
        (SOLO, 0),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?1 || '-title', '{}', 0, ?2, NULL)",
            rusqlite::params![id, hidden],
        )
        .unwrap();
    }
    link(&conn, SLAVE_A, MASTER_A);
    link(&conn, SLAVE_B, MASTER_B);
    link(&conn, GONE, HIDDEN);
    (dir, conn)
}

fn question(id: &str, master: &str, no: i64, source: &str, at: i64, status: &str) -> QuestionRow {
    QuestionRow {
        id: id.to_owned(),
        master_thread_id: master.to_owned(),
        no,
        source_kind: "user".to_owned(),
        source_thread_id: source.to_owned(),
        source_turn_id: String::new(),
        source_message_id: None,
        source_seq_no: None,
        source_turn_no: None,
        source_excerpt: None,
        source_title: None,
        title: format!("question {id}"),
        body: "body".to_owned(),
        options: Vec::new(),
        answer_to_thread_id: source.to_owned(),
        status: status.to_owned(),
        answer_text: None,
        answer_option: None,
        answered_at_ms: None,
        lease_until_ms: None,
        delivery_attempts: 0,
        delivery_error: None,
        delivered_at_ms: None,
        delivered_segment_id: None,
        void_by: None,
        void_reason: None,
        revision: 0,
        created_at_ms: at,
        updated_at_ms: at,
        via_peer_message_id: None,
        card_kind: None,
    }
}

#[test]
fn empty_table_has_no_items() {
    let (_dir, conn) = setup();
    let all = pending_all(&conn).unwrap();
    assert!(all.items.is_empty());
    assert_eq!(all.count, 0);
}

#[test]
fn pending_across_masters_oldest_first() {
    let (_dir, conn) = setup();
    for row in [
        question("q-b-late", MASTER_B, 1, MASTER_B, LATE, STATUS_PENDING),
        question("q-a-mid", MASTER_A, 2, SLAVE_A, MIDDLE, STATUS_PENDING),
        question("q-a-early", MASTER_A, 1, MASTER_A, EARLY, STATUS_PENDING),
        question("q-b-same", MASTER_B, 2, MASTER_B, MIDDLE, STATUS_PENDING),
    ] {
        insert(&conn, &row).unwrap();
    }
    let all = pending_all(&conn).unwrap();
    let ids: Vec<&str> = all.items.iter().map(|i| i.question.id.as_str()).collect();
    // 同一毫秒按主对话 id 再按编号排，结果稳定。
    assert_eq!(ids, ["q-a-early", "q-a-mid", "q-b-same", "q-b-late"]);
    assert_eq!(all.count, 4);
}

#[test]
fn only_pending_on_visible_masters_with_titles() {
    let (_dir, conn) = setup();
    for row in [
        question("q-pending", MASTER_A, 1, SLAVE_A, EARLY, STATUS_PENDING),
        question("q-answered", MASTER_A, 2, SLAVE_A, EARLY, STATUS_ANSWERED),
        question("q-void", MASTER_A, 3, SLAVE_A, EARLY, STATUS_VOID),
        question("q-hidden", HIDDEN, 1, HIDDEN, EARLY, STATUS_PENDING),
        question("q-gone", MASTER_B, 1, GONE, MIDDLE, STATUS_PENDING),
    ] {
        insert(&conn, &row).unwrap();
    }
    let all = pending_all(&conn).unwrap();
    let ids: Vec<&str> = all.items.iter().map(|i| i.question.id.as_str()).collect();
    assert_eq!(ids, ["q-pending", "q-gone"]);
    let first = &all.items[0];
    assert_eq!(first.master_title.as_deref(), Some("master-a-title"));
    assert_eq!(first.source_thread_title.as_deref(), Some("slave-a-title"));
    assert_eq!(first.question.source_thread_id, SLAVE_A);
    assert_eq!(all.items[1].source_thread_title, None);
}

#[test]
fn groups_not_linked_as_master_are_not_counted() {
    let (_dir, conn) = setup();
    for row in [
        question("q-linked", MASTER_A, 1, SLAVE_A, EARLY, STATUS_PENDING),
        question("q-solo", SOLO, 1, SOLO, EARLY, STATUS_PENDING),
        question("q-slave-own", SLAVE_A, 1, SLAVE_A, MIDDLE, STATUS_PENDING),
    ] {
        insert(&conn, &row).unwrap();
    }
    let all = pending_all(&conn).unwrap();
    let ids: Vec<&str> = all.items.iter().map(|i| i.question.id.as_str()).collect();
    assert_eq!(
        ids,
        ["q-linked"],
        "未关联的组和从对话自己名下的旧组都不统计"
    );
    assert_eq!(all.count, 1);
    // 之后成了主对话，它名下的记录就跟着主对话的表一起显示。
    link(&conn, "solo-kid", SOLO);
    assert_eq!(pending_all(&conn).unwrap().count, 2);
}
