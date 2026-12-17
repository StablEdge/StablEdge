//! 重定位模式（`workspace_relocate_preview` + 重定位模式的 confirm）判定表，接口-A §3.1。
use super::tests::{insert_thread, request, workspace};
use super::*;
use crate::storage::db::constants::{WORKSPACE_KIND_COMPOSITE, WORKSPACE_MARKER_FILE};
use crate::storage::db::{workspace_get, workspace_upsert, WorkspaceRow};
use tempfile::{tempdir, TempDir};

struct Fixture {
    user_root: TempDir,
    old_dir: TempDir,
    new_dir: TempDir,
}

/// 库里有本地项目 `ws-x`（原路径 old_dir，一个对话），新目录 new_dir 里没有 `.sd`。
fn fixture() -> Fixture {
    let fixture = Fixture {
        user_root: tempdir().unwrap(),
        old_dir: tempdir().unwrap(),
        new_dir: tempdir().unwrap(),
    };
    let conn = open_user_db(fixture.user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-x", fixture.old_dir.path())).unwrap();
    insert_thread(&conn, "thread-1", "ws-x");
    fixture
}

impl Fixture {
    fn preview(&self, path: &Path) -> Result<WorkspaceReconcilePlan, ReconcileError> {
        workspace_relocate_dry_run(self.user_root.path(), "ws-x", path.to_path_buf())
    }

    fn row(&self) -> WorkspaceRow {
        let conn = open_user_db(self.user_root.path()).unwrap();
        workspace_get(&conn, "ws-x").unwrap().unwrap()
    }
}

#[test]
fn missing_target_is_reported_by_its_own_code() {
    let fx = fixture();
    let error =
        workspace_relocate_dry_run(fx.user_root.path(), "ws-gone", fx.new_dir.path().into())
            .unwrap_err();
    assert_eq!(error, ReconcileError::TargetNotFound("ws-gone".into()));
}

#[test]
fn only_local_workspaces_can_relocate() {
    let fx = fixture();
    let conn = open_user_db(fx.user_root.path()).unwrap();
    let composite = WorkspaceRow {
        kind: WORKSPACE_KIND_COMPOSITE.to_owned(),
        ..workspace("ws-group", fx.old_dir.path())
    };
    workspace_upsert(&conn, &composite).unwrap();
    let error =
        workspace_relocate_dry_run(fx.user_root.path(), "ws-group", fx.new_dir.path().into())
            .unwrap_err();
    assert_eq!(
        error,
        ReconcileError::KindUnsupported(WORKSPACE_KIND_COMPOSITE.into())
    );
}

#[test]
fn a_file_or_missing_path_is_not_a_directory() {
    let fx = fixture();
    let file = fx.new_dir.path().join("file.txt");
    std::fs::write(&file, b"x").unwrap();
    assert!(matches!(
        fx.preview(&file),
        Err(ReconcileError::NotDirectory(_))
    ));
    assert!(matches!(
        fx.preview(&fx.new_dir.path().join("gone")),
        Err(ReconcileError::NotDirectory(_))
    ));
}

#[test]
fn another_workspace_marker_is_never_overwritten() {
    let fx = fixture();
    let other = tempdir().unwrap();
    let conn = open_user_db(fx.user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-y", other.path())).unwrap();
    write_marker(fx.new_dir.path(), "ws-y").unwrap();

    let error = fx.preview(fx.new_dir.path()).unwrap_err();

    assert_eq!(
        error,
        ReconcileError::MarkerMismatch {
            marker_uuid: "ws-y".into(),
            marker_workspace_name: Some("ws-y".into()),
        }
    );
    assert_eq!(read_marker(fx.new_dir.path()).unwrap().uuid, "ws-y");
    // 不在本账号库里的 uuid 不给名字。
    write_marker(fx.new_dir.path(), "ws-elsewhere").unwrap();
    assert!(matches!(
        fx.preview(fx.new_dir.path()),
        Err(ReconcileError::MarkerMismatch {
            marker_workspace_name: None,
            ..
        })
    ));
}

#[test]
fn a_directory_registered_to_another_local_workspace_is_claimed() {
    let fx = fixture();
    let conn = open_user_db(fx.user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-z", fx.new_dir.path())).unwrap();
    // 联调组的兼容根不算占用。
    let composite = WorkspaceRow {
        kind: WORKSPACE_KIND_COMPOSITE.to_owned(),
        ..workspace("ws-group", fx.new_dir.path())
    };
    workspace_upsert(&conn, &composite).unwrap();

    assert_eq!(
        fx.preview(fx.new_dir.path()).unwrap_err(),
        ReconcileError::PathClaimed {
            conflict_uuids: vec!["ws-z".into()]
        }
    );
}

#[test]
fn same_path_is_an_idempotent_refresh_without_confirmation() {
    let fx = fixture();
    write_marker(fx.old_dir.path(), "ws-x").unwrap();
    let plan = fx.preview(fx.old_dir.path()).unwrap();
    assert_eq!(plan.action, WorkspaceReconcileAction::IdempotentRefresh);
    assert!(!plan.requires_confirmation);
    assert_eq!(plan.marker_status, WorkspaceMarkerStatus::Match);
    assert_eq!(plan.relocate_uuid.as_deref(), Some("ws-x"));

    let applied = workspace_reconcile_apply_db(fx.user_root.path(), request(plan, false)).unwrap();
    assert!(applied.result.relocated.is_none());
    assert!(!applied.archive_restored);
}

#[test]
fn matching_marker_at_a_new_path_is_a_move() {
    let fx = fixture();
    write_marker(fx.new_dir.path(), "ws-x").unwrap();
    let plan = fx.preview(fx.new_dir.path()).unwrap();
    assert_eq!(plan.action, WorkspaceReconcileAction::Move);
    assert!(plan.requires_confirmation);
    assert_eq!(plan.marker_status, WorkspaceMarkerStatus::Match);
    let target = plan.target.clone().unwrap();
    assert_eq!((target.uuid.as_str(), target.thread_count), ("ws-x", 1));
    assert!(target.path_exists, "复制场景：原位置还在");

    let unconfirmed =
        workspace_reconcile_apply_db(fx.user_root.path(), request(plan.clone(), false));
    assert!(matches!(unconfirmed, Err(ReconcileError::Failed(_))));
    let applied = workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap();

    assert!(applied.result.relocated.is_some());
    assert_eq!(
        dry_run::normalized_path(&fx.row().path),
        dry_run::normalized_path(fx.new_dir.path())
    );
}

#[test]
fn missing_or_invalid_marker_is_a_move_that_writes_the_expected_uuid() {
    for invalid in [false, true] {
        let fx = fixture();
        if invalid {
            std::fs::write(fx.new_dir.path().join(WORKSPACE_MARKER_FILE), b"not json").unwrap();
        }
        let plan = fx.preview(fx.new_dir.path()).unwrap();
        let expected = if invalid {
            WorkspaceMarkerStatus::Invalid
        } else {
            WorkspaceMarkerStatus::Missing
        };
        assert_eq!(plan.action, WorkspaceReconcileAction::Move);
        assert_eq!(plan.marker_status, expected);
        assert!(plan.requires_confirmation);

        workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap();

        assert_eq!(read_marker(fx.new_dir.path()).unwrap().uuid, "ws-x");
    }
}

#[test]
fn changes_after_preview_make_the_relocation_plan_stale() {
    let fx = fixture();
    let plan = fx.preview(fx.new_dir.path()).unwrap();
    let conn = open_user_db(fx.user_root.path()).unwrap();
    insert_thread(&conn, "thread-added-after-preview", "ws-x");
    drop(conn);

    let error = workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap_err();

    assert_eq!(error, ReconcileError::PlanStale);
    assert!(!fx.new_dir.path().join(WORKSPACE_MARKER_FILE).exists());
    assert_eq!(
        dry_run::normalized_path(&fx.row().path),
        dry_run::normalized_path(fx.old_dir.path())
    );
}

#[test]
fn rejections_found_at_confirm_keep_their_own_codes() {
    let fx = fixture();
    let plan = fx.preview(fx.new_dir.path()).unwrap();
    let conn = open_user_db(fx.user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-z", fx.new_dir.path())).unwrap();
    drop(conn);
    assert!(matches!(
        workspace_reconcile_apply_db(fx.user_root.path(), request(plan.clone(), true)),
        Err(ReconcileError::PathClaimed { .. })
    ));
    let conn = open_user_db(fx.user_root.path()).unwrap();
    conn.execute_batch(
        "DELETE FROM thread WHERE workspace_uuid='ws-x'; \
         DELETE FROM workspace WHERE uuid IN ('ws-z','ws-x');",
    )
    .unwrap();
    drop(conn);
    assert_eq!(
        workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap_err(),
        ReconcileError::TargetNotFound("ws-x".into())
    );
}
