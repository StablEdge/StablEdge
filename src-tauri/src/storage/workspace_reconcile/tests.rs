use super::*;
use crate::storage::db::constants::WORKSPACE_KIND_LOCAL;
use crate::storage::db::{
    runtime_get, workspace_get, workspace_upsert, WorkspaceRow, USER_DB_FILE,
};
use rusqlite::{params, Connection};
use tempfile::tempdir;

pub(super) fn workspace(uuid: &str, path: &Path) -> WorkspaceRow {
    WorkspaceRow {
        uuid: uuid.to_owned(),
        path: path.to_path_buf(),
        name: uuid.to_owned(),
        created_at: "created".to_owned(),
        last_opened_at: "opened".to_owned(),
        is_pinned: false,
        kind: WORKSPACE_KIND_LOCAL.to_owned(),
        ssh_profile_id: None,
        sort_order: None,
        archived_at: None,
    }
}

pub(super) fn insert_thread(conn: &Connection, id: &str, workspace_uuid: &str) {
    conn.execute(
        "INSERT INTO thread(id,title,meta_json,updated_at,workspace_uuid) \
         VALUES (?1,?2,'{}','1',?3)",
        params![id, id, workspace_uuid],
    )
    .unwrap();
}

pub(super) fn request(
    plan: WorkspaceReconcilePlan,
    confirmed: bool,
) -> WorkspaceReconcileApplyRequest {
    WorkspaceReconcileApplyRequest {
        plan,
        confirmed,
        restore_archived: false,
    }
}

#[test]
fn integrity_report_lists_orphan_threads_without_reclassifying_them_global() {
    let user_root = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    insert_thread(&conn, "orphan-thread", "missing-workspace");
    drop(conn);
    let report = workspace_integrity_report(user_root.path()).unwrap();

    assert_eq!(
        report.orphan_threads,
        vec![OrphanThreadInfo {
            id: "orphan-thread".into(),
            title: "orphan-thread".into(),
            workspace_uuid: "missing-workspace".into(),
            updated_at: "1".into(),
        }]
    );
}

#[test]
fn new_workspace_plan_keeps_its_generated_uuid_when_confirmed() {
    let user_root = tempdir().unwrap();
    let project = tempdir().unwrap();
    let plan =
        workspace_reconcile_dry_run(user_root.path(), project.path().to_path_buf(), None).unwrap();
    assert_eq!(plan.action, WorkspaceReconcileAction::Register);
    assert!(plan.marker_uuid.is_none());
    assert!(plan.target.is_none());
    assert!(plan.relocate_uuid.is_none());
    let proposed_uuid = plan.proposed_uuid.clone();

    let result = workspace_reconcile_apply(user_root.path(), request(plan, false)).unwrap();

    assert_eq!(result.workspace_uuid, proposed_uuid);
    assert!(result.relocated.is_none());
    assert_eq!(read_marker(project.path()).unwrap().uuid, proposed_uuid);
}

#[test]
fn conflict_plan_reports_both_path_and_marker_workspace_uuids() {
    let user_root = tempdir().unwrap();
    let project = tempdir().unwrap();
    let other_project = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("path-workspace", project.path())).unwrap();
    workspace_upsert(&conn, &workspace("marker-workspace", other_project.path())).unwrap();
    drop(conn);
    write_marker(project.path(), "marker-workspace").unwrap();

    let plan =
        workspace_reconcile_dry_run(user_root.path(), project.path().to_path_buf(), None).unwrap();

    assert_eq!(plan.action, WorkspaceReconcileAction::Conflict);
    assert_eq!(
        plan.conflict_uuids,
        vec!["marker-workspace", "path-workspace"]
    );
    // 前端只读 target：markerUuid 在冲突里就取它。
    assert_eq!(plan.target.unwrap().uuid, "marker-workspace");
    assert_eq!(plan.marker_status, WorkspaceMarkerStatus::Match);
}

#[test]
fn changed_thread_impact_makes_confirmation_plan_stale() {
    let user_root = tempdir().unwrap();
    let project = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("old-workspace", project.path())).unwrap();
    insert_thread(&conn, "thread-1", "old-workspace");
    drop(conn);
    write_marker(project.path(), "marker-workspace").unwrap();
    let plan =
        workspace_reconcile_dry_run(user_root.path(), project.path().to_path_buf(), None).unwrap();

    let conn = open_user_db(user_root.path()).unwrap();
    insert_thread(&conn, "thread-added-after-preview", "old-workspace");
    drop(conn);
    let error = workspace_reconcile_apply(user_root.path(), request(plan, true)).unwrap_err();

    assert_eq!(error, "workspace reconciliation plan is stale");
    let conn = open_user_db(user_root.path()).unwrap();
    assert!(workspace_get(&conn, "old-workspace").unwrap().is_some());
    assert!(workspace_get(&conn, "marker-workspace").unwrap().is_none());
}

#[test]
fn confirmed_rebind_updates_truth_and_rebuilds_derived_index_atomically() {
    let user_root = tempdir().unwrap();
    let project = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("old-workspace", project.path())).unwrap();
    insert_thread(&conn, "thread-1", "old-workspace");
    conn.execute(
        "INSERT INTO workspace_thread(workspace_uuid,thread_id) VALUES (?1,?2)",
        params!["old-workspace", "thread-1"],
    )
    .unwrap();
    let composite_path = user_root.path().join("composite");
    workspace_upsert(
        &conn,
        &WorkspaceRow {
            kind: "composite".to_owned(),
            ..workspace("composite-workspace", &composite_path)
        },
    )
    .unwrap();
    conn.execute(
        "INSERT INTO workspace_member(
           composite_uuid,member_uuid,member_path,member_name,
           role_description,is_primary,position
         ) VALUES('composite-workspace','old-workspace',?1,'member','',1,0)",
        [project.path().to_string_lossy().as_ref()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO output(
           id,idempotency_key,workspace_uuid,thread_id,file_name,stored_path,
           file_size,source,\"primary\",created_at
         ) VALUES('output-1','output-key','old-workspace','thread-1',
           'result.txt','result.txt',1,'test',1,1)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO runtime_state(key,value) VALUES('active_workspace_uuid','old-workspace')",
        [],
    )
    .unwrap();
    drop(conn);
    write_marker(project.path(), "marker-workspace").unwrap();

    let plan =
        workspace_reconcile_dry_run(user_root.path(), project.path().to_path_buf(), None).unwrap();
    assert_eq!(plan.action, WorkspaceReconcileAction::Rebind);
    assert_eq!(plan.source_uuid.as_deref(), Some("old-workspace"));
    assert_eq!(plan.proposed_uuid, "marker-workspace");
    assert_eq!(plan.existing_names, vec!["old-workspace"]);
    assert_eq!(plan.target.as_ref().unwrap().uuid, "old-workspace");

    let result = workspace_reconcile_apply(user_root.path(), request(plan, true)).unwrap();

    assert_eq!(result.thread_count_before, result.thread_count_after);
    assert_eq!(result.rebound_thread_ids, vec!["thread-1"]);
    assert!(result.relocated.is_none());
    let conn = Connection::open(user_root.path().join(USER_DB_FILE)).unwrap();
    assert!(workspace_get(&conn, "old-workspace").unwrap().is_none());
    assert!(workspace_get(&conn, "marker-workspace").unwrap().is_some());
    let one = |sql: &str| {
        conn.query_row(sql, [], |row| row.get::<_, String>(0))
            .unwrap()
    };
    assert_eq!(
        one("SELECT workspace_uuid FROM thread WHERE id='thread-1'"),
        "marker-workspace"
    );
    assert_eq!(
        one("SELECT workspace_uuid FROM workspace_thread WHERE thread_id='thread-1'"),
        "marker-workspace"
    );
    assert_eq!(
        one("SELECT workspace_uuid FROM output WHERE id='output-1'"),
        "marker-workspace"
    );
    assert_eq!(
        one("SELECT member_uuid FROM workspace_member WHERE composite_uuid='composite-workspace'"),
        "marker-workspace"
    );
    assert_eq!(
        one("SELECT value FROM runtime_state WHERE key='active_workspace_uuid'"),
        "marker-workspace"
    );
}

#[test]
fn rebind_failure_rolls_back_workspace_and_thread_relationships() {
    let user_root = tempdir().unwrap();
    let project = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("old-workspace", project.path())).unwrap();
    insert_thread(&conn, "thread-1", "old-workspace");
    conn.execute_batch(
        "CREATE TRIGGER inject_rebind_failure \
         BEFORE UPDATE OF workspace_uuid ON thread \
         BEGIN SELECT RAISE(ABORT, 'injected rebind failure'); END;",
    )
    .unwrap();
    drop(conn);
    write_marker(project.path(), "marker-workspace").unwrap();
    let plan =
        workspace_reconcile_dry_run(user_root.path(), project.path().to_path_buf(), None).unwrap();

    let error = workspace_reconcile_apply(user_root.path(), request(plan, true)).unwrap_err();

    assert!(error.contains("injected rebind failure"));
    let conn = Connection::open(user_root.path().join(USER_DB_FILE)).unwrap();
    assert!(workspace_get(&conn, "old-workspace").unwrap().is_some());
    assert!(workspace_get(&conn, "marker-workspace").unwrap().is_none());
    assert_eq!(
        conn.query_row(
            "SELECT workspace_uuid FROM thread WHERE id='thread-1'",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap(),
        "old-workspace"
    );
}

/// 新建入口经 `.sd` 认出搬走的项目：判定与原来一样是 move，只是多填了 target / markerStatus，
/// 确认后库内路径跟着改写并留下 pending 键（文件型记录由 `finish_relocation` 补）。
#[test]
fn create_entry_move_fills_target_and_rewrites_paths_in_the_same_transaction() {
    let user_root = tempdir().unwrap();
    let old_dir = tempdir().unwrap();
    let new_dir = tempdir().unwrap();
    let conn = open_user_db(user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-x", old_dir.path())).unwrap();
    insert_thread(&conn, "thread-1", "ws-x");
    drop(conn);
    write_marker(new_dir.path(), "ws-x").unwrap();

    let plan =
        workspace_reconcile_dry_run(user_root.path(), new_dir.path().to_path_buf(), None).unwrap();

    assert_eq!(plan.action, WorkspaceReconcileAction::Move);
    assert!(plan.requires_confirmation);
    assert_eq!(plan.marker_status, WorkspaceMarkerStatus::Match);
    assert!(plan.relocate_uuid.is_none());
    let target = plan.target.clone().unwrap();
    assert_eq!(target.uuid, "ws-x");
    assert_eq!(target.thread_count, 1);
    assert!(target.path_exists);
    assert!(target.archived_at.is_none());

    let result = workspace_reconcile_apply(user_root.path(), request(plan, true)).unwrap();

    assert_eq!(result.workspace_uuid, "ws-x");
    assert!(result.rebound_thread_ids.is_empty());
    let relocated = result.relocated.expect("move reports the relocation");
    assert_eq!(relocated.new_path, plan_path(new_dir.path()));
    let conn = open_user_db(user_root.path()).unwrap();
    let row = workspace_get(&conn, "ws-x").unwrap().unwrap();
    assert_eq!(
        dry_run::normalized_path(&row.path),
        dry_run::normalized_path(new_dir.path())
    );
    assert!(runtime_get(&conn, &relocate_db::pending_key("ws-x"))
        .unwrap()
        .is_some());
}

fn plan_path(path: &Path) -> String {
    crate::security::path_norm::external_string(&std::fs::canonicalize(path).unwrap())
}
