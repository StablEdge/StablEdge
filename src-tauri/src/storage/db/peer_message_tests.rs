use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn row(id: &str, to: &str, created_at_ms: i64) -> PeerMessageRow {
    PeerMessageRow {
        id: id.into(),
        chain_id: "chain".into(),
        from_thread_id: "a".into(),
        from_title: "A".into(),
        from_workspace_uuid: None,
        to_thread_id: to.into(),
        in_reply_to: None,
        hop: 0,
        body: "hi".into(),
        status: STATUS_QUEUED.into(),
        claim_id: None,
        lease_until_ms: None,
        replied_at_ms: None,
        created_at_ms,
    }
}

fn add_thread(conn: &Connection, id: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at) VALUES (?1, '', '{}', 0)",
        [id],
    )
    .unwrap();
}

#[test]
fn open_creates_from_replied_index_idempotently() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    ensure_from_replied_index(&conn);
    let found: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
            [INDEX_PEER_MESSAGE_FROM_REPLIED],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(found, 1);
}

#[test]
fn insert_get_and_mark_replied_once() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("pm_1", "b", 10)).unwrap();
    assert_eq!(get(&conn, "pm_1").unwrap(), Some(row("pm_1", "b", 10)));
    assert_eq!(get(&conn, "pm_missing").unwrap(), None);
    assert!(mark_replied(&conn, "pm_1", 20).unwrap());
    assert!(
        !mark_replied(&conn, "pm_1", 21).unwrap(),
        "second reply loses"
    );
    assert_eq!(get(&conn, "pm_1").unwrap().unwrap().replied_at_ms, Some(20));
}

#[test]
fn claim_lease_expiry_and_settle() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("pm_2", "b", 2)).unwrap();
    insert(&conn, &row("pm_1", "b", 1)).unwrap();
    insert(&conn, &row("pm_other", "c", 1)).unwrap();
    let ids: Vec<String> = claimable(&conn, "b", 100)
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .collect();
    assert_eq!(ids, ["pm_1", "pm_2"], "oldest first, other inbox excluded");

    lease(&conn, &ids, "claim-1", 200).unwrap();
    assert!(claimable(&conn, "b", 150).unwrap().is_empty(), "leased");
    assert_eq!(
        claimable(&conn, "b", 200).unwrap().len(),
        2,
        "lease expired"
    );

    assert_eq!(
        settle(&conn, "b", "claim-x", true, 160).unwrap(),
        0,
        "unknown claim"
    );
    assert_eq!(settle(&conn, "b", "claim-1", false, 160).unwrap(), 2);
    assert_eq!(claimable(&conn, "b", 160).unwrap().len(), 2, "released");

    lease(&conn, &ids, "claim-2", 300).unwrap();
    assert_eq!(settle(&conn, "b", "claim-2", true, 170).unwrap(), 2);
    assert!(
        claimable(&conn, "b", 1_000).unwrap().is_empty(),
        "delivered"
    );
    assert_eq!(
        settle(&conn, "b", "claim-2", true, 180).unwrap(),
        0,
        "late settle"
    );
    assert_eq!(queued_threads(&conn).unwrap(), ["c"]);
}

#[test]
fn rate_count_uses_window_start() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert(&conn, &row("pm_1", "b", 10)).unwrap();
    insert(&conn, &row("pm_2", "b", 20)).unwrap();
    assert_eq!(count_recent_to(&conn, "b", 15).unwrap(), 1);
    assert_eq!(count_recent_to(&conn, "b", 0).unwrap(), 2);
    assert_eq!(count_recent_to(&conn, "c", 0).unwrap(), 0);
}

#[test]
fn delete_thread_drops_queued_inbox_and_orphaned_history() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    add_thread(&conn, "a");
    insert(&conn, &row("pm_queued", "b", 1)).unwrap();
    let mut delivered = row("pm_delivered", "b", 2);
    delivered.status = STATUS_DELIVERED.into();
    insert(&conn, &delivered).unwrap();

    // b 被删：发给它的排队消息作废；已送达的仍留着（发件方 a 还在）。
    delete_thread(&conn, "b").unwrap();
    assert_eq!(get(&conn, "pm_queued").unwrap(), None);
    assert!(get(&conn, "pm_delivered").unwrap().is_some());

    // a 也删了：双方都不在，已送达的一并清掉。
    conn.execute("DELETE FROM thread WHERE id = 'a'", [])
        .unwrap();
    delete_thread(&conn, "a").unwrap();
    assert_eq!(get(&conn, "pm_delivered").unwrap(), None);
}
