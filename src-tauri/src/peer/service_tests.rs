use super::*;
use crate::storage::db::open_user_db;
use tempfile::{tempdir, TempDir};

const NOW: i64 = 1_000_000;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, title, hidden, ws) in [
        ("a", "对话 A", 0, Some("ws-1")),
        ("b", "对话 B", 0, None),
        ("hidden", "子代理", 1, None),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
             VALUES (?1, ?2, '{}', 0, ?3, ?4)",
            rusqlite::params![id, title, hidden, ws],
        )
        .unwrap();
    }
    (dir, conn)
}

fn code(result: Result<Sent, PeerError>) -> &'static str {
    result.unwrap_err().code
}

#[test]
fn send_records_sender_snapshot_and_opens_a_chain() {
    let (_dir, conn) = setup();
    let sent = send(&conn, "a", " b ", "  你好  ", NOW).unwrap();
    assert!(sent.message_id.starts_with(MESSAGE_ID_PREFIX));
    assert_eq!((sent.to_thread_id.as_str(), sent.hop), ("b", 0));
    let row = store::get(&conn, &sent.message_id).unwrap().unwrap();
    assert_eq!(row.body, "你好");
    assert_eq!(row.from_title, "对话 A");
    assert_eq!(row.from_workspace_uuid.as_deref(), Some("ws-1"));
    assert_eq!(row.chain_id, sent.chain_id);
    let again = send(&conn, "a", "b", "再来", NOW).unwrap();
    assert_ne!(again.chain_id, sent.chain_id, "each send is a new chain");
}

#[test]
fn send_rejects_bad_targets_and_bodies() {
    let (_dir, conn) = setup();
    assert_eq!(code(send(&conn, "a", "a", "x", NOW)), codes::SELF_TARGET);
    assert_eq!(
        code(send(&conn, "a", "missing", "x", NOW)),
        codes::THREAD_NOT_FOUND
    );
    assert_eq!(
        code(send(&conn, "a", "hidden", "x", NOW)),
        codes::THREAD_NOT_FOUND
    );
    assert_eq!(
        code(send(&conn, "hidden", "b", "x", NOW)),
        codes::THREAD_NOT_FOUND
    );
    assert_eq!(code(send(&conn, "a", "b", "   ", NOW)), codes::BODY_INVALID);
    let long = "字".repeat(BODY_MAX_CHARS + 1);
    assert_eq!(code(send(&conn, "a", "b", &long, NOW)), codes::BODY_INVALID);
    assert!(send(&conn, "a", "b", &"字".repeat(BODY_MAX_CHARS), NOW).is_ok());
}

#[test]
fn rate_limit_is_per_target_and_window() {
    let (_dir, conn) = setup();
    for _ in 0..RATE_LIMIT_PER_TARGET {
        send(&conn, "a", "b", "x", NOW).unwrap();
    }
    let limited = send(&conn, "a", "b", "x", NOW).unwrap_err();
    assert_eq!(limited.code, codes::RATE_LIMITED);
    assert!(limited.retryable());
    assert!(
        send(&conn, "b", "a", "x", NOW).is_ok(),
        "other inbox unaffected"
    );
    assert!(
        send(&conn, "a", "b", "x", NOW + RATE_WINDOW_MS + 1).is_ok(),
        "window slid"
    );
}

#[test]
fn reply_goes_back_to_sender_once_and_counts_hops() {
    let (_dir, conn) = setup();
    let first = send(&conn, "a", "b", "问", NOW).unwrap();
    assert_eq!(
        code(reply(&conn, "a", &first.message_id, "x", NOW)),
        codes::REPLY_NOT_RECIPIENT
    );
    assert_eq!(
        code(reply(&conn, "b", "pm_missing", "x", NOW)),
        codes::MESSAGE_NOT_FOUND
    );
    assert_eq!(
        code(reply(&conn, "b", &first.message_id, " ", NOW)),
        codes::BODY_INVALID
    );

    let answer = reply(&conn, "b", &first.message_id, "答", NOW).unwrap();
    assert_eq!((answer.to_thread_id.as_str(), answer.hop), ("a", 1));
    assert_eq!(answer.chain_id, first.chain_id);
    let row = store::get(&conn, &answer.message_id).unwrap().unwrap();
    assert_eq!(row.in_reply_to.as_deref(), Some(first.message_id.as_str()));
    assert_eq!(
        code(reply(&conn, "b", &first.message_id, "再答", NOW)),
        codes::ALREADY_REPLIED
    );
}

#[test]
fn rejected_reply_does_not_consume_the_reply() {
    let (_dir, conn) = setup();
    let first = send(&conn, "b", "a", "问", NOW).unwrap();
    for _ in 0..RATE_LIMIT_PER_TARGET {
        send(&conn, "a", "b", "占满 b 的收件额度", NOW).unwrap();
    }
    assert_eq!(
        code(reply(&conn, "a", &first.message_id, "答", NOW)),
        codes::RATE_LIMITED
    );
    assert!(store::get(&conn, &first.message_id)
        .unwrap()
        .unwrap()
        .replied_at_ms
        .is_none());
    assert!(reply(
        &conn,
        "a",
        &first.message_id,
        "答",
        NOW + RATE_WINDOW_MS + 1
    )
    .is_ok());
}

#[test]
fn hop_limit_stops_long_chains() {
    let (_dir, conn) = setup();
    let mut last = send(&conn, "a", "b", "0", NOW).unwrap();
    let mut now = NOW;
    for hop in 1..=HOP_LIMIT {
        // 每跳换一个分钟窗口，不让限流先触发。
        now += RATE_WINDOW_MS + 1;
        let replier = if hop % 2 == 1 { "b" } else { "a" };
        last = reply(&conn, replier, &last.message_id, "n", now).unwrap();
        assert_eq!(last.hop, hop);
    }
    let replier = if (HOP_LIMIT + 1) % 2 == 1 { "b" } else { "a" };
    let blocked = reply(
        &conn,
        replier,
        &last.message_id,
        "n",
        now + RATE_WINDOW_MS + 1,
    );
    assert_eq!(code(blocked), codes::HOP_LIMIT);
}

#[test]
fn claim_batches_leases_and_settles() {
    let (_dir, conn) = setup();
    assert_eq!(claim(&conn, "b", NOW).unwrap(), None);
    let one = send(&conn, "a", "b", "一", NOW).unwrap();
    let two = send(&conn, "a", "b", "二", NOW + 1).unwrap();
    let (claim_id, views) = claim(&conn, "b", NOW + 2).unwrap().unwrap();
    let ids: Vec<&str> = views.iter().map(|v| v.id.as_str()).collect();
    assert_eq!(ids, [one.message_id.as_str(), two.message_id.as_str()]);
    assert_eq!(views[0].from_title, "对话 A");
    assert_eq!(claim(&conn, "b", NOW + 3).unwrap(), None, "leased");

    assert_eq!(settle(&conn, "b", &claim_id, false, NOW + 4).unwrap(), 2);
    let (again, _) = claim(&conn, "b", NOW + 5).unwrap().unwrap();
    assert_ne!(again, claim_id);
    assert_eq!(settle(&conn, "b", &again, true, NOW + 6).unwrap(), 2);
    assert_eq!(
        claim(&conn, "b", NOW + CLAIM_LEASE_MS * 2).unwrap(),
        None,
        "delivered"
    );
}

#[test]
fn claim_takes_three_letters_at_once_ordered_by_created_at() {
    let (_dir, conn) = setup();
    // 写入顺序与发送时间错开，认领结果仍按 created_at 排。
    let third = send(&conn, "a", "b", "三", NOW + 2).unwrap();
    let first = send(&conn, "a", "b", "一", NOW).unwrap();
    let second = send(&conn, "a", "b", "二", NOW + 1).unwrap();
    let (claim_id, views) = claim(&conn, "b", NOW + 3).unwrap().unwrap();
    let ids: Vec<&str> = views.iter().map(|v| v.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            first.message_id.as_str(),
            second.message_id.as_str(),
            third.message_id.as_str()
        ]
    );
    let bodies: Vec<&str> = views.iter().map(|v| v.body.as_str()).collect();
    assert_eq!(bodies, ["一", "二", "三"]);
    assert_eq!(
        claim(&conn, "b", NOW + 4).unwrap(),
        None,
        "all three leased"
    );
    assert_eq!(settle(&conn, "b", &claim_id, true, NOW + 5).unwrap(), 3);
    assert_eq!(
        claim(&conn, "b", NOW + CLAIM_LEASE_MS * 2).unwrap(),
        None,
        "delivered once"
    );
}

#[test]
fn expired_lease_can_be_reclaimed() {
    let (_dir, conn) = setup();
    send(&conn, "a", "b", "一", NOW).unwrap();
    let (first, _) = claim(&conn, "b", NOW).unwrap().unwrap();
    let (second, _) = claim(&conn, "b", NOW + CLAIM_LEASE_MS).unwrap().unwrap();
    assert_ne!(first, second);
    assert_eq!(
        settle(&conn, "b", &first, true, NOW + CLAIM_LEASE_MS + 1).unwrap(),
        0,
        "stale claim"
    );
}
