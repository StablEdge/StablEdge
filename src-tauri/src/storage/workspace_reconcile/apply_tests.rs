//! 对账改绑后检索索引跟着改绑：按新项目检索仍能搜到改绑过来的对话，按旧项目搜不到。
use super::super::{
    workspace_reconcile_apply, workspace_reconcile_dry_run, WorkspaceReconcileAction,
    WorkspaceReconcileApplyRequest,
};
use crate::recall::conversation::{reindex_thread, search};
use crate::storage::db::constants::WORKSPACE_KIND_LOCAL;
use crate::storage::db::{open_user_db, workspace_upsert, WorkspaceRow};
use crate::storage::workspace_marker::write_marker;
use rusqlite::params;
use std::path::Path;
use tempfile::tempdir;

const OLD_WORKSPACE: &str = "old-workspace";
const MARKER_WORKSPACE: &str = "marker-workspace";
const THREAD: &str = "thread-1";
const NEEDLE: &str = "rebindneedle";
const SEARCH_LIMIT: usize = 10;

fn search_in(user_root: &Path, workspace_uuid: &str) -> Vec<String> {
    let conn = open_user_db(user_root).unwrap();
    search(
        &conn,
        Some(workspace_uuid),
        NEEDLE,
        SEARCH_LIMIT,
        None,
        None,
    )
    .unwrap()
    .into_iter()
    .map(|hit| hit.thread_id)
    .collect()
}

fn index_rows_in(user_root: &Path, workspace_uuid: &str) -> i64 {
    let conn = open_user_db(user_root).unwrap();
    conn.query_row(
        "SELECT COUNT(*) FROM conversation_visible_fts WHERE workspace_uuid=?1",
        [workspace_uuid],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn rebind_moves_search_index_rows_to_the_target_workspace() {
    let user_root = tempdir().unwrap();
    let project = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    let old = WorkspaceRow {
        uuid: OLD_WORKSPACE.to_owned(),
        path: project.path().to_path_buf(),
        name: OLD_WORKSPACE.to_owned(),
        created_at: "created".to_owned(),
        last_opened_at: "opened".to_owned(),
        is_pinned: false,
        kind: WORKSPACE_KIND_LOCAL.to_owned(),
        ssh_profile_id: None,
        sort_order: None,
        archived_at: None,
    };
    workspace_upsert(&conn, &old).unwrap();
    conn.execute(
        "INSERT INTO thread(id,title,meta_json,updated_at,workspace_uuid,is_hidden) \
         VALUES (?1,?1,'{}','1',?2,0)",
        params![THREAD, OLD_WORKSPACE],
    )
    .unwrap();
    let content = serde_json::json!([{
        "id": "seg-1", "seqNo": 1, "createdAt": 1, "role": "user", "segType": "user",
        "content": format!("find the {NEEDLE} here"),
    }])
    .to_string();
    reindex_thread(&conn, THREAD, Some(OLD_WORKSPACE), &content).unwrap();
    drop(conn);
    assert_eq!(search_in(user_root.path(), OLD_WORKSPACE), [THREAD]);
    write_marker(project.path(), MARKER_WORKSPACE).unwrap();

    let plan =
        workspace_reconcile_dry_run(user_root.path(), project.path().to_path_buf(), None).unwrap();
    assert_eq!(plan.action, WorkspaceReconcileAction::Rebind);
    workspace_reconcile_apply(
        user_root.path(),
        WorkspaceReconcileApplyRequest {
            plan,
            confirmed: true,
            restore_archived: false,
        },
    )
    .unwrap();

    assert_eq!(search_in(user_root.path(), MARKER_WORKSPACE), [THREAD]);
    assert!(search_in(user_root.path(), OLD_WORKSPACE).is_empty());
    assert_eq!(index_rows_in(user_root.path(), OLD_WORKSPACE), 0);
    assert_eq!(index_rows_in(user_root.path(), MARKER_WORKSPACE), 1);
}
