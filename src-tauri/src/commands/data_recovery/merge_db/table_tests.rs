//! 绑定域合并：`workspace_thread` 只接受和目标库 `thread.workspace_uuid` 一致的行，
//! 不会把旧备份里「(旧项目, 已换走的对话)」插回去。

use super::super::{merge_database_domain, RecoveryDomain};
use super::{BINDING_INDEX_TABLE, BINDING_MISMATCH_WARNING};
use crate::storage::db::open_user_db;
use rusqlite::{params, Connection};
use std::path::Path;
use tempfile::tempdir;

const OLD_PROJECT: &str = "ws-old";
const NEW_PROJECT: &str = "ws-new";
const THREAD_MOVED: &str = "t-moved";
const THREAD_UNINDEXED: &str = "t-unindexed";
const THREAD_ABSENT: &str = "t-absent";

fn insert_workspace(conn: &Connection, uuid: &str) {
    conn.execute(
        "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at)
         VALUES (?1, ?2, ?1, '1', '1')",
        params![uuid, format!("C:/{uuid}")],
    )
    .unwrap();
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

fn index_rows(root: &Path, thread_id: &str) -> Vec<String> {
    let conn = open_user_db(root).unwrap();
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

#[test]
fn bindings_merge_only_accepts_rows_matching_target_thread_owner() {
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let source_db = open_user_db(source.path()).unwrap();
    let target_db = open_user_db(target.path()).unwrap();
    for conn in [&source_db, &target_db] {
        insert_workspace(conn, OLD_PROJECT);
        insert_workspace(conn, NEW_PROJECT);
    }
    // 旧备份：对话还在旧项目时的索引，加上一条目标库里没有的对话。
    insert_index(&source_db, OLD_PROJECT, THREAD_MOVED);
    insert_index(&source_db, NEW_PROJECT, THREAD_MOVED);
    insert_index(&source_db, OLD_PROJECT, THREAD_UNINDEXED);
    insert_index(&source_db, OLD_PROJECT, THREAD_ABSENT);
    // 目标库：对话已换到新项目；另一条对话真源在旧项目，但缺索引行。
    insert_thread(&target_db, THREAD_MOVED, NEW_PROJECT);
    insert_index(&target_db, NEW_PROJECT, THREAD_MOVED);
    insert_thread(&target_db, THREAD_UNINDEXED, OLD_PROJECT);
    drop(source_db);
    drop(target_db);

    let result =
        merge_database_domain(source.path(), target.path(), RecoveryDomain::Bindings).unwrap();

    assert_eq!(
        index_rows(target.path(), THREAD_MOVED),
        vec![NEW_PROJECT.to_string()],
        "a stale (old project, moved thread) row must not be inserted back"
    );
    assert_eq!(
        index_rows(target.path(), THREAD_UNINDEXED),
        vec![OLD_PROJECT.to_string()],
        "a row that matches thread.workspace_uuid is still restored"
    );
    assert!(
        index_rows(target.path(), THREAD_ABSENT).is_empty(),
        "an index row for a thread missing from the target is not restored"
    );
    assert_eq!(result.counter.imported, 1);
    assert_eq!(result.counter.skipped, 3);
    assert_eq!(result.counter.conflicted, 0);
    let mismatch_warning = format!("{BINDING_INDEX_TABLE}: 2 {BINDING_MISMATCH_WARNING}");
    assert!(
        result.warnings.contains(&mismatch_warning),
        "rejected rows are reported once: {:?}",
        result.warnings
    );
}
