use super::*;
use crate::security::thread_scope::ProjectMemoryScope::{Global, Project, Unknown};
use crate::storage::db::constants::USER_DB_FILE;
use crate::storage::workspace_ops::register_workspace;
use rusqlite::params;
use std::path::Path;
use tempfile::tempdir;

fn insert_thread(user_root: &Path, thread_id: &str, workspace_uuid: Option<&str>) {
    let conn = open_user_db(user_root).unwrap();
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, created_at, is_hidden, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', 1, 0, ?2)",
        params![thread_id, workspace_uuid],
    )
    .unwrap();
}

fn project(user_root: &Path, name: &str, dir: &Path) -> String {
    register_workspace(user_root, dir.into(), Some(name.into()))
        .unwrap()
        .uuid
}

fn remove_db_files(user_root: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(user_root.join(format!("{USER_DB_FILE}{suffix}")));
    }
}

/// 让后续开库必然失败：把 `user.db` 换成同名目录。命中缓存的查询不会再碰它。
fn break_user_db(user_root: &Path) {
    remove_db_files(user_root);
    std::fs::create_dir(user_root.join(USER_DB_FILE)).unwrap();
}

#[test]
fn determinate_scopes_are_served_from_cache_without_opening_the_db() {
    let user_root = tempdir().unwrap();
    let dir = tempdir().unwrap();
    let uuid = project(user_root.path(), "p", dir.path());
    insert_thread(user_root.path(), "tp", Some(&uuid));
    insert_thread(user_root.path(), "tg", None);
    let resolver = ThreadScopeResolver::new(user_root.path());
    let expected = Project {
        workspace_uuid: uuid,
    };
    assert_eq!(resolver.project_memory_scope("tp"), expected);
    assert_eq!(resolver.project_memory_scope("tg"), Global);

    break_user_db(user_root.path());
    assert_eq!(resolver.project_memory_scope(" tp "), expected);
    assert_eq!(resolver.project_memory_scope("tg"), Global);
}

#[test]
fn unknown_is_not_cached_so_a_later_binding_is_seen() {
    let user_root = tempdir().unwrap();
    let dir = tempdir().unwrap();
    let uuid = project(user_root.path(), "p", dir.path());
    let resolver = ThreadScopeResolver::new(user_root.path());
    assert_eq!(resolver.project_memory_scope("late"), Unknown);
    insert_thread(user_root.path(), "late", Some(&uuid));
    assert_eq!(
        resolver.project_memory_scope("late"),
        Project {
            workspace_uuid: uuid
        }
    );
}

#[test]
fn open_failure_is_not_cached() {
    let user_root = tempdir().unwrap();
    insert_thread(user_root.path(), "tg", None);
    let resolver = ThreadScopeResolver::new(user_root.path());
    let db = user_root.path().join(USER_DB_FILE);
    let parked = user_root.path().join("parked.db");
    std::fs::rename(&db, &parked).unwrap();
    remove_db_files(user_root.path());
    std::fs::create_dir(&db).unwrap();
    assert_eq!(resolver.project_memory_scope("tg"), Unknown);
    std::fs::remove_dir(&db).unwrap();
    std::fs::rename(&parked, &db).unwrap();
    assert_eq!(resolver.project_memory_scope("tg"), Global);
}

#[test]
fn invalidate_drops_cached_memory_scope() {
    let user_root = tempdir().unwrap();
    insert_thread(user_root.path(), "t1", None);
    insert_thread(user_root.path(), "t2", None);
    let resolver = ThreadScopeResolver::new(user_root.path());
    assert_eq!(resolver.project_memory_scope("t1"), Global);
    assert_eq!(resolver.project_memory_scope("t2"), Global);
    break_user_db(user_root.path());

    resolver.invalidate(" t1 ");
    assert_eq!(resolver.project_memory_scope("t1"), Unknown);
    assert_eq!(resolver.project_memory_scope("t2"), Global);

    resolver.invalidate_all();
    assert_eq!(resolver.project_memory_scope("t2"), Unknown);
}

#[test]
fn invalidate_lets_a_rebound_thread_resolve_to_its_new_workspace() {
    let user_root = tempdir().unwrap();
    let a = tempdir().unwrap();
    let b = tempdir().unwrap();
    let ua = project(user_root.path(), "a", a.path());
    let ub = project(user_root.path(), "b", b.path());
    insert_thread(user_root.path(), "t", Some(&ua));
    let resolver = ThreadScopeResolver::new(user_root.path());
    let in_a = Project { workspace_uuid: ua };
    assert_eq!(resolver.project_memory_scope("t"), in_a);
    open_user_db(user_root.path())
        .unwrap()
        .execute(
            "UPDATE thread SET workspace_uuid = ?1 WHERE id = 't'",
            params![ub],
        )
        .unwrap();
    // 未失效前仍是缓存值：调用方改绑定后必须 invalidate。
    assert_eq!(resolver.project_memory_scope("t"), in_a);
    resolver.invalidate("t");
    assert_eq!(
        resolver.project_memory_scope("t"),
        Project { workspace_uuid: ub }
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn async_entry_uses_the_shared_cache() {
    let user_root = tempdir().unwrap();
    insert_thread(user_root.path(), "tg", None);
    let resolver = Arc::new(ThreadScopeResolver::new(user_root.path()));
    assert_eq!(resolver.project_memory_scope_async("tg").await, Global);
    break_user_db(user_root.path());
    assert_eq!(resolver.project_memory_scope_async("tg").await, Global);
    assert_eq!(resolver.project_memory_scope_async("").await, Unknown);
}
