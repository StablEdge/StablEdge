//! 删除项目的连带范围：以 `thread.workspace_uuid` 真源为准，派生索引 `workspace_thread`
//! 里的陈旧行只清索引，不连带删除已经换到别的项目的会话。

use super::super::db::{
    open_user_db, runtime_get, workspace_get, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
};
use super::super::workspace_ops::{register_workspace, set_active_uuid};
use super::{delete_workspace_records, workspace_delete_plan};
use rusqlite::{params, Connection};
use std::path::Path;
use tempfile::{tempdir, TempDir};

const THREAD_OWNED: &str = "t-owned";
const THREAD_MOVED: &str = "t-moved";
const THREAD_UNINDEXED: &str = "t-unindexed";

struct Fixture {
    user_root: TempDir,
    _old_dir: TempDir,
    _new_dir: TempDir,
    old_uuid: String,
    new_uuid: String,
}

fn fixture() -> Fixture {
    let user_root = tempdir().unwrap();
    let old_dir = tempdir().unwrap();
    let new_dir = tempdir().unwrap();
    let old_uuid = register_workspace(user_root.path(), old_dir.path().to_path_buf(), None)
        .unwrap()
        .uuid;
    let new_uuid = register_workspace(user_root.path(), new_dir.path().to_path_buf(), None)
        .unwrap()
        .uuid;
    Fixture {
        user_root,
        _old_dir: old_dir,
        _new_dir: new_dir,
        old_uuid,
        new_uuid,
    }
}

fn insert_thread(conn: &Connection, thread_id: &str, workspace_uuid: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, \
         workspace_uuid) VALUES (?1, 'T', '{}', '1', 1, 0, ?2)",
        params![thread_id, workspace_uuid],
    )
    .unwrap();
}

fn insert_index(conn: &Connection, workspace_uuid: &str, thread_id: &str) {
    conn.execute(
        "INSERT INTO workspace_thread (workspace_uuid, thread_id) VALUES (?1, ?2)",
        params![workspace_uuid, thread_id],
    )
    .unwrap();
}

fn thread_exists(user_root: &Path, thread_id: &str) -> bool {
    let conn = open_user_db(user_root).unwrap();
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM thread WHERE id = ?1)",
        params![thread_id],
        |row| row.get(0),
    )
    .unwrap()
}

fn index_rows(user_root: &Path, thread_id: &str) -> Vec<String> {
    let conn = open_user_db(user_root).unwrap();
    let mut stmt = conn
        .prepare(
            "SELECT workspace_uuid FROM workspace_thread WHERE thread_id = ?1 \
             ORDER BY workspace_uuid",
        )
        .unwrap();
    let rows = stmt
        .query_map(params![thread_id], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    rows
}

/// 对话已换到新项目，但索引里还残留旧项目的行（例如数据找回把旧备份的绑定插了回来）。
fn seed_moved_thread(f: &Fixture) {
    let conn = open_user_db(f.user_root.path()).unwrap();
    insert_thread(&conn, THREAD_OWNED, &f.old_uuid);
    insert_index(&conn, &f.old_uuid, THREAD_OWNED);
    insert_thread(&conn, THREAD_MOVED, &f.new_uuid);
    insert_index(&conn, &f.new_uuid, THREAD_MOVED);
    insert_index(&conn, &f.old_uuid, THREAD_MOVED);
}

#[test]
fn delete_plan_skips_thread_moved_to_another_project() {
    let f = fixture();
    seed_moved_thread(&f);

    let plan = workspace_delete_plan(f.user_root.path(), &f.old_uuid)
        .unwrap()
        .expect("delete plan");

    assert_eq!(plan.thread_ids, vec![THREAD_OWNED.to_string()]);
}

#[test]
fn delete_keeps_moved_thread_and_its_current_binding() {
    let f = fixture();
    seed_moved_thread(&f);

    delete_workspace_records(f.user_root.path(), &f.old_uuid).unwrap();

    assert!(!thread_exists(f.user_root.path(), THREAD_OWNED));
    assert!(
        thread_exists(f.user_root.path(), THREAD_MOVED),
        "a thread that moved to another project must survive deleting its old project"
    );
    assert_eq!(
        index_rows(f.user_root.path(), THREAD_MOVED),
        vec![f.new_uuid.clone()],
        "the current binding stays and the stale old-project row is cleared"
    );
}

#[test]
fn delete_clears_stale_index_rows_of_deleted_project() {
    let f = fixture();
    seed_moved_thread(&f);

    delete_workspace_records(f.user_root.path(), &f.old_uuid).unwrap();

    let conn = open_user_db(f.user_root.path()).unwrap();
    let stale: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM workspace_thread WHERE workspace_uuid = ?1",
            params![f.old_uuid],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stale, 0);
}

#[test]
fn delete_follows_source_of_truth_when_index_row_is_missing() {
    let f = fixture();
    let conn = open_user_db(f.user_root.path()).unwrap();
    insert_thread(&conn, THREAD_UNINDEXED, &f.old_uuid);
    drop(conn);

    let plan = workspace_delete_plan(f.user_root.path(), &f.old_uuid)
        .unwrap()
        .expect("delete plan");
    assert_eq!(plan.thread_ids, vec![THREAD_UNINDEXED.to_string()]);

    delete_workspace_records(f.user_root.path(), &f.old_uuid).unwrap();
    assert!(!thread_exists(f.user_root.path(), THREAD_UNINDEXED));
}

#[test]
fn delete_workspace_records_removes_workspace_and_bound_threads() {
    let user_root = tempdir().unwrap();
    let ws = tempdir().unwrap();
    let row = register_workspace(user_root.path(), ws.path().to_path_buf(), None).unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    insert_thread(&conn, "t1", &row.uuid);
    conn.execute(
        "INSERT INTO segment (id, thread_id, content_json, created_at) \
         VALUES ('s1', 't1', '[]', '1')",
        [],
    )
    .unwrap();
    insert_index(&conn, &row.uuid, "t1");
    set_active_uuid(user_root.path(), Some(&row.uuid)).unwrap();

    let plan = workspace_delete_plan(user_root.path(), &row.uuid)
        .unwrap()
        .expect("delete plan");
    assert_eq!(plan.thread_ids, vec!["t1"]);
    delete_workspace_records(user_root.path(), &row.uuid).unwrap();

    let conn = open_user_db(user_root.path()).unwrap();
    assert!(workspace_get(&conn, &row.uuid).unwrap().is_none());
    assert!(!thread_exists(user_root.path(), "t1"));
    assert_eq!(
        runtime_get(&conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID).unwrap(),
        None
    );
}

fn sidebar_rows(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

#[test]
fn delete_workspace_records_purges_its_sidebar_folders_only() {
    let f = fixture();
    let conn = open_user_db(f.user_root.path()).unwrap();
    insert_thread(&conn, THREAD_OWNED, &f.old_uuid);
    insert_thread(&conn, THREAD_MOVED, &f.new_uuid);
    for (folder, ws, thread) in [
        ("folder-old", &f.old_uuid, THREAD_OWNED),
        ("folder-new", &f.new_uuid, THREAD_MOVED),
    ] {
        conn.execute(
            "INSERT INTO sidebar_folder (id, workspace_uuid, name, icon, color, pinned, \
             position, created_at, updated_at) VALUES (?1, ?2, 'n', 'folder', 'neutral', 0, 0, 1, 1)",
            params![folder, ws],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO thread_folder (thread_id, folder_id, updated_at) VALUES (?1, ?2, 1)",
            params![thread, folder],
        )
        .unwrap();
    }
    drop(conn);

    delete_workspace_records(f.user_root.path(), &f.old_uuid).unwrap();

    let conn = open_user_db(f.user_root.path()).unwrap();
    assert_eq!(sidebar_rows(&conn, "sidebar_folder"), 1);
    assert_eq!(sidebar_rows(&conn, "thread_folder"), 1);
}

fn insert_subagent(conn: &Connection, thread_id: &str, workspace_uuid: &str, meta: &str) {
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, \
         workspace_uuid) VALUES (?1, 'T', ?3, '1', 1, 1, ?2)",
        params![thread_id, workspace_uuid, meta],
    )
    .unwrap();
}

fn parent_meta(user_root: &Path, thread_id: &str) -> Option<String> {
    let conn = open_user_db(user_root).unwrap();
    conn.query_row(
        "SELECT json_extract(meta_json, '$.parentThreadId') FROM thread WHERE id = ?1",
        params![thread_id],
        |row| row.get(0),
    )
    .unwrap()
}

/// Q-286-6：删项目不是用户删父对话，子代理线程一条不动——名下父对话的子线程、父对话在别的
/// 项目的、证明不了父对话的、挂在别的项目里的都留下；只经实例行登记的补记父对话，留待
/// 0.4.7 清理证明「父对话已删」。
#[test]
fn delete_workspace_leaves_every_subagent_thread() {
    let f = fixture();
    let conn = open_user_db(f.user_root.path()).unwrap();
    insert_thread(&conn, "t-parent", &f.old_uuid);
    insert_thread(&conn, "t-other", &f.new_uuid);
    let child_of = |parent: &str| format!(r#"{{"parentThreadId":"{parent}"}}"#);
    insert_subagent(&conn, "subagent-one", &f.old_uuid, &child_of("t-parent"));
    insert_subagent(&conn, "subagent-foreign", &f.old_uuid, &child_of("t-other"));
    insert_subagent(&conn, "subagent-orphan", &f.old_uuid, "{}");
    insert_subagent(&conn, "subagent-away", &f.new_uuid, &child_of("t-parent"));
    insert_subagent(&conn, "subagent-inst", &f.old_uuid, "{}");
    conn.execute(
        "INSERT INTO subagent_instance (parent_thread_id, instance_id, agent_name, capability, \
         child_thread_id, created_at, updated_at) \
         VALUES ('t-parent', 'i1', 'researcher', 'readonly', 'subagent-inst', 1, 1)",
        [],
    )
    .unwrap();
    drop(conn);

    let plan = workspace_delete_plan(f.user_root.path(), &f.old_uuid)
        .unwrap()
        .expect("delete plan");
    assert_eq!(plan.thread_ids, vec!["t-parent".to_string()]);
    delete_workspace_records(f.user_root.path(), &f.old_uuid).unwrap();

    assert!(!thread_exists(f.user_root.path(), "t-parent"));
    for kept in [
        "t-other",
        "subagent-one",
        "subagent-foreign",
        "subagent-orphan",
        "subagent-away",
        "subagent-inst",
    ] {
        assert!(
            thread_exists(f.user_root.path(), kept),
            "{kept} must survive"
        );
    }
    assert_eq!(
        parent_meta(f.user_root.path(), "subagent-inst").as_deref(),
        Some("t-parent")
    );
    assert_eq!(parent_meta(f.user_root.path(), "subagent-orphan"), None);
}
