use super::*;
use crate::storage::db::open_user_db;
use tempfile::{tempdir, TempDir};

const NOW: i64 = 1_000;

fn setup() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden, ws) in [
        ("m", 0, Some("ws-1")),
        ("a", 0, Some("ws-1")),
        ("b", 0, None),
        ("c", 0, Some("ws-2")),
        ("m2", 0, Some("ws-1")),
        ("hidden", 1, Some("ws-1")),
    ] {
        insert_thread(&conn, id, hidden, ws);
    }
    (dir, conn)
}

fn insert_thread(conn: &Connection, id: &str, hidden: i64, ws: Option<&str>) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
         VALUES (?1, '', '{}', 0, ?2, ?3)",
        rusqlite::params![id, hidden, ws],
    )
    .unwrap();
}

fn code<T: std::fmt::Debug>(result: LinkResult<T>) -> &'static str {
    result.unwrap_err().code
}

fn owned(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|id| (*id).to_owned()).collect()
}

fn slave_ids(group: &ThreadLinkGroup) -> Vec<&str> {
    group.slaves.iter().map(|s| s.thread_id.as_str()).collect()
}

#[test]
fn set_appends_and_computes_cross_workspace() {
    let (_dir, conn) = setup();
    let first = set(&conn, "a", "m", NOW).unwrap();
    assert_eq!(first.changed_masters, ["m"]);
    assert!(!first.value.cross_workspace);
    let group = set(&conn, "b", "m", NOW).unwrap().value;
    assert_eq!(slave_ids(&group), ["a", "b"]);
    assert_eq!(group.master_workspace_uuid.as_deref(), Some("ws-1"));
    assert!(group.cross_workspace);
    assert!(!group.slaves[0].cross_workspace);
    assert!(group.slaves[1].cross_workspace);
    assert_eq!(group.slaves[1].sort_order, 1);
    assert_eq!(group.slaves[1].report_seq, 0);
    assert_eq!(group.slaves[1].report_state, None);
}

#[test]
fn set_rejects_self_missing_and_hidden() {
    let (_dir, conn) = setup();
    assert_eq!(code(set(&conn, "a", "a", NOW)), codes::THREAD_LINK_SELF);
    assert_eq!(
        code(set(&conn, "gone", "m", NOW)),
        codes::THREAD_LINK_NOT_FOUND
    );
    assert_eq!(
        code(set(&conn, "a", "gone", NOW)),
        codes::THREAD_LINK_NOT_FOUND
    );
    assert_eq!(
        code(set(&conn, "hidden", "m", NOW)),
        codes::THREAD_LINK_NOT_FOUND
    );
    assert_eq!(
        code(set(&conn, "a", "hidden", NOW)),
        codes::THREAD_LINK_NOT_FOUND
    );
}

#[test]
fn set_keeps_a_single_level() {
    let (_dir, conn) = setup();
    set(&conn, "a", "m", NOW).unwrap();
    assert_eq!(code(set(&conn, "b", "a", NOW)), codes::THREAD_LINK_DEPTH);
    assert_eq!(code(set(&conn, "m", "m2", NOW)), codes::THREAD_LINK_DEPTH);
}

#[test]
fn set_enforces_the_slave_limit_but_not_for_the_same_master() {
    let (_dir, conn) = setup();
    for index in 0..THREAD_LINK_MAX_SLAVES {
        let id = format!("s{index}");
        insert_thread(&conn, &id, 0, Some("ws-1"));
        set(&conn, &id, "m", NOW).unwrap();
    }
    assert_eq!(code(set(&conn, "a", "m", NOW)), codes::THREAD_LINK_LIMIT);
    let again = set(&conn, "s0", "m", NOW).unwrap();
    assert!(again.changed_masters.is_empty());
    assert_eq!(again.value.slaves.len(), THREAD_LINK_MAX_SLAVES);
}

#[test]
fn set_on_an_existing_slave_moves_it_to_the_end_of_the_new_master() {
    let (_dir, conn) = setup();
    set(&conn, "a", "m", NOW).unwrap();
    set(&conn, "b", "m2", NOW).unwrap();
    let moved = set(&conn, "a", "m2", NOW + 1).unwrap();
    assert_eq!(moved.changed_masters, ["m2", "m"]);
    assert_eq!(slave_ids(&moved.value), ["b", "a"]);
    assert_eq!(moved.value.slaves[1].created_at_ms, NOW + 1);
    let groups = list_groups(&conn).unwrap();
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].master_thread_id, "m2");
}

#[test]
fn remove_and_remove_all_are_idempotent() {
    let (_dir, conn) = setup();
    set(&conn, "a", "m", NOW).unwrap();
    set(&conn, "b", "m", NOW).unwrap();
    assert_eq!(remove(&conn, "a").unwrap().changed_masters, ["m"]);
    assert!(remove(&conn, "a").unwrap().changed_masters.is_empty());
    assert_eq!(remove_all(&conn, "m").unwrap().changed_masters, ["m"]);
    assert!(remove_all(&conn, "m").unwrap().changed_masters.is_empty());
    assert!(list_groups(&conn).unwrap().is_empty());
}

#[test]
fn promote_puts_the_old_master_first_and_keeps_sibling_order() {
    let (_dir, conn) = setup();
    for slave in ["a", "b", "c"] {
        set(&conn, slave, "m", NOW).unwrap();
    }
    let promoted = promote(&conn, "b", NOW + 5).unwrap();
    assert_eq!(promoted.changed_masters, ["m", "b"]);
    let group = promoted.value;
    assert_eq!(group.master_thread_id, "b");
    assert_eq!(group.master_workspace_uuid, None);
    assert_eq!(slave_ids(&group), ["m", "a", "c"]);
    let orders: Vec<i64> = group.slaves.iter().map(|s| s.sort_order).collect();
    assert_eq!(orders, [0, 1, 2]);
    assert!(group.slaves.iter().all(|s| s.cross_workspace));
    assert_eq!(group.slaves[1].created_at_ms, NOW);
    assert_eq!(list_groups(&conn).unwrap().len(), 1);
}

#[test]
fn promote_of_a_non_slave_is_a_conflict() {
    let (_dir, conn) = setup();
    assert_eq!(
        code(promote(&conn, "a", NOW)),
        codes::THREAD_LINK_STATE_CONFLICT
    );
}

#[test]
fn reorder_requires_the_exact_slave_set() {
    let (_dir, conn) = setup();
    for slave in ["a", "b", "c"] {
        set(&conn, slave, "m", NOW).unwrap();
    }
    let group = reorder(&conn, "m", &owned(&["c", "a", "b"])).unwrap().value;
    assert_eq!(slave_ids(&group), ["c", "a", "b"]);
    for wrong in [
        vec!["c", "a"],
        vec!["c", "a", "b", "m2"],
        vec!["c", "a", "m2"],
    ] {
        assert_eq!(
            code(reorder(&conn, "m", &owned(&wrong))),
            codes::THREAD_LINK_STATE_CONFLICT
        );
    }
}

#[test]
fn deleting_either_end_drops_the_relation() {
    let (_dir, conn) = setup();
    set(&conn, "a", "m", NOW).unwrap();
    set(&conn, "b", "m2", NOW).unwrap();
    on_thread_deleted(&conn, "a").unwrap();
    on_thread_deleted(&conn, "m2").unwrap();
    assert!(list_groups(&conn).unwrap().is_empty());
}

#[test]
fn workspace_change_refreshes_cross_workspace() {
    let (_dir, conn) = setup();
    set(&conn, "a", "m", NOW).unwrap();
    conn.execute(
        "UPDATE thread SET workspace_uuid = 'ws-2' WHERE id = 'a'",
        [],
    )
    .unwrap();
    on_workspace_changed(&conn, "a").unwrap();
    let group = &list_groups(&conn).unwrap()[0];
    assert!(group.cross_workspace);
    assert_eq!(group.slaves[0].workspace_uuid.as_deref(), Some("ws-2"));
    on_workspace_changed(&conn, "unrelated").unwrap();
}

#[test]
fn list_groups_skips_dangling_rows() {
    let (_dir, conn) = setup();
    set(&conn, "a", "m", NOW).unwrap();
    conn.execute("DELETE FROM thread WHERE id = 'm'", [])
        .unwrap();
    assert!(list_groups(&conn).unwrap().is_empty());
}
