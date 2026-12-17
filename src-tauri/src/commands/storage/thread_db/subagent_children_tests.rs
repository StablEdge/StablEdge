use super::super::super::{save_messages, set_thread_hidden, set_threads_archived};
use super::super::{delete_thread, delete_thread_rows, delete_thread_with_children};
use super::*;
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn insert_thread(conn: &Connection, id: &str, hidden: bool) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, msg_count) \
         VALUES (?1, 'T', '{}', '1', 1, ?2, 0)",
        params![id, hidden as i64],
    )
    .unwrap();
}

/// 不经 [`mark_hidden_child`] 的过滤，直接把父对话写进 meta（造边界数据用）。
fn force_parent(conn: &Connection, id: &str, parent: &str) {
    conn.execute(
        "UPDATE thread SET meta_json = json_set(meta_json, ?3, ?2) WHERE id = ?1",
        params![id, parent, PARENT_META_PATH],
    )
    .unwrap();
}

fn insert_instance(conn: &Connection, parent: &str, instance: &str, child: &str) {
    conn.execute(
        "INSERT INTO subagent_instance \
           (parent_thread_id, instance_id, agent_name, capability, child_thread_id, created_at, updated_at) \
         VALUES (?1, ?2, 'researcher', 'readonly', ?3, 1, 1)",
        params![parent, instance, child],
    )
    .unwrap();
}

fn exists(conn: &Connection, id: &str) -> bool {
    conn.query_row("SELECT COUNT(*) FROM thread WHERE id = ?1", [id], |row| {
        row.get::<_, i64>(0)
    })
    .unwrap()
        > 0
}

fn parent_of(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT json_extract(meta_json, ?2) FROM thread WHERE id = ?1",
        params![id, PARENT_META_PATH],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn one_off_children_go_with_their_parent_and_nothing_else_does() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden) in [("p", false), ("q", false), ("subagent-a", true)] {
        insert_thread(&conn, id, hidden);
    }
    mark_hidden_child(&conn, "subagent-a", Some(true), Some("p")).unwrap();
    // 别的对话的子线程、没记父对话的旧子线程、不是子代理的隐藏线程、普通对话：都不能被连带删。
    for id in ["subagent-b", "subagent-old", "task-node-x"] {
        insert_thread(&conn, id, true);
    }
    insert_thread(&conn, "subagent-visible", false);
    mark_hidden_child(&conn, "subagent-b", Some(true), Some("q")).unwrap();
    force_parent(&conn, "task-node-x", "p");
    force_parent(&conn, "subagent-visible", "p");

    let removed = delete_thread_with_children(&conn, "p").unwrap();

    assert_eq!(removed, vec!["subagent-a".to_owned()]);
    assert!(!exists(&conn, "p") && !exists(&conn, "subagent-a"));
    for kept in [
        "q",
        "subagent-b",
        "subagent-old",
        "task-node-x",
        "subagent-visible",
    ] {
        assert!(exists(&conn, kept), "{kept} must survive");
    }
}

/// 删除入口的开关：不传 true（自动删除）只删这一条，一次性子线程和实例子线程都留着；传 true 才连带。
#[test]
fn only_an_explicit_cascade_flag_takes_subagent_threads_along() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden) in [
        ("p", false),
        ("subagent-a", true),
        ("subagent-instance-1", true),
    ] {
        insert_thread(&conn, id, hidden);
    }
    mark_hidden_child(&conn, "subagent-a", Some(true), Some("p")).unwrap();
    insert_instance(&conn, "p", "i1", "subagent-instance-1");

    assert!(delete_thread_rows(&conn, "p", false).unwrap().is_empty());
    assert!(!exists(&conn, "p"));
    assert!(exists(&conn, "subagent-a") && exists(&conn, "subagent-instance-1"));
    // 实例行随父对话删了，父对话已写进子线程 meta，0.4.7 孤儿清理仍能证明归属。
    assert_eq!(
        parent_of(&conn, "subagent-instance-1").as_deref(),
        Some("p")
    );

    insert_thread(&conn, "r", false);
    insert_thread(&conn, "subagent-c", true);
    mark_hidden_child(&conn, "subagent-c", Some(true), Some("r")).unwrap();
    assert_eq!(
        delete_thread_rows(&conn, "r", true).unwrap(),
        vec!["subagent-c".to_owned()]
    );
    assert!(!exists(&conn, "r") && !exists(&conn, "subagent-c"));
    assert!(exists(&conn, "subagent-a"));
}

#[test]
fn instance_children_are_found_through_their_instance_row() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (id, hidden) in [
        ("p", false),
        ("q", false),
        ("subagent-instance-1", true),
        ("subagent-instance-2", true),
    ] {
        insert_thread(&conn, id, hidden);
    }
    insert_instance(&conn, "p", "i1", "subagent-instance-1");
    insert_instance(&conn, "q", "i2", "subagent-instance-2");

    let removed = delete_thread_with_children(&conn, "p").unwrap();

    assert_eq!(removed, vec!["subagent-instance-1".to_owned()]);
    assert!(!exists(&conn, "subagent-instance-1"));
    assert!(exists(&conn, "subagent-instance-2"));
    let q_instances: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM subagent_instance WHERE parent_thread_id = 'q'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(q_instances, 1);
}

#[test]
fn nested_and_cyclic_children_are_each_deleted_once() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_thread(&conn, "p", false);
    for id in ["subagent-x", "subagent-y"] {
        insert_thread(&conn, id, true);
    }
    force_parent(&conn, "subagent-x", "p");
    force_parent(&conn, "subagent-y", "subagent-x");
    // 坏数据成环：y 名下的实例线程又指回 x（x → y → x）。
    insert_instance(&conn, "subagent-y", "loop", "subagent-x");

    let mut removed = delete_thread_with_children(&conn, "p").unwrap();
    removed.sort();

    assert_eq!(
        removed,
        vec!["subagent-x".to_owned(), "subagent-y".to_owned()]
    );
    assert!(!exists(&conn, "subagent-x") && !exists(&conn, "subagent-y"));
}

/// 父对话 p 名下一条一次性子线程、一条实例子线程，再挂一条孙线程。
fn seed_family(conn: &Connection) {
    for (id, hidden) in [
        ("p", false),
        ("subagent-a", true),
        ("subagent-i", true),
        ("subagent-g", true),
    ] {
        insert_thread(conn, id, hidden);
    }
    mark_hidden_child(conn, "subagent-a", Some(true), Some("p")).unwrap();
    insert_instance(conn, "p", "i1", "subagent-i");
    force_parent(conn, "subagent-g", "subagent-a");
}

const FAMILY_CHILDREN: [&str; 3] = ["subagent-a", "subagent-i", "subagent-g"];

#[test]
fn count_matches_what_a_user_delete_takes() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_family(&conn);
    insert_thread(&conn, "lonely", false);

    assert_eq!(descendants(&conn, "p").unwrap().len(), 3);
    assert_eq!(descendants(&conn, "lonely").unwrap().len(), 0);
    assert_eq!(delete_thread_with_children(&conn, "p").unwrap().len(), 3);
}

#[test]
fn internal_rollback_delete_does_not_cascade() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_family(&conn);

    delete_thread(&conn, "p").unwrap();

    assert!(!exists(&conn, "p"));
    for kept in FAMILY_CHILDREN {
        assert!(exists(&conn, kept), "{kept} must survive a non-user delete");
    }
}

#[test]
fn archive_hide_and_clear_leave_children_alone() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    seed_family(&conn);

    set_threads_archived(&conn, &["p".to_owned()], Some(1)).unwrap();
    set_threads_archived(&conn, &["p".to_owned()], None).unwrap();
    set_thread_hidden(&conn, "p", true).unwrap();
    set_thread_hidden(&conn, "p", false).unwrap();
    save_messages(&conn, "p", "[]", 0).unwrap();

    for kept in FAMILY_CHILDREN {
        assert!(exists(&conn, kept), "{kept} must survive");
    }
    assert_eq!(descendants(&conn, "p").unwrap().len(), 3);
}

#[test]
fn parent_is_recorded_only_for_hidden_subagent_threads() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for id in ["subagent-z", "plain", "subagent-self", "task-node"] {
        insert_thread(&conn, id, false);
    }
    mark_hidden_child(&conn, "subagent-z", Some(true), Some("p")).unwrap();
    mark_hidden_child(&conn, "plain", None, Some("p")).unwrap();
    mark_hidden_child(&conn, "subagent-self", Some(true), Some("subagent-self")).unwrap();
    mark_hidden_child(&conn, "task-node", Some(true), Some("p")).unwrap();

    assert_eq!(parent_of(&conn, "subagent-z").as_deref(), Some("p"));
    assert_eq!(parent_of(&conn, "plain"), None);
    assert_eq!(parent_of(&conn, "subagent-self"), None);
    assert_eq!(parent_of(&conn, "task-node"), None);
    let hidden: i64 = conn
        .query_row(
            "SELECT is_hidden FROM thread WHERE id = 'plain'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(hidden, 0);
}
