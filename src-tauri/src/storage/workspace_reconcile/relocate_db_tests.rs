//! Move 的库内改写（接口-A §5.1）：同一事务里改路径列、写 pending 键，失败整体回滚。
use super::tests::{insert_thread, request, workspace};
use super::*;
use crate::storage::db::constants::WORKSPACE_KIND_COMPOSITE;
use crate::storage::db::{
    runtime_get, workspace_get, workspace_set_archived_at, workspace_upsert, WorkspaceRow,
};
use rusqlite::{params, Connection};
use tempfile::{tempdir, TempDir};

const OTHER_ROOT: &str = "elsewhere-root";

struct Fixture {
    user_root: TempDir,
    old_dir: TempDir,
    new_dir: TempDir,
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// `ws-x`（old_dir）带一个对话、一个联调组成员快照、两条产物、两条终端历史；新目录有 `.sd`=ws-x。
fn fixture() -> Fixture {
    let fx = Fixture {
        user_root: tempdir().unwrap(),
        old_dir: tempdir().unwrap(),
        new_dir: tempdir().unwrap(),
    };
    let old = fx.old_dir.path();
    let other = fx.user_root.path().join(OTHER_ROOT);
    let conn = open_user_db(fx.user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-x", old)).unwrap();
    insert_thread(&conn, "thread-1", "ws-x");
    for (uuid, root) in [("group-a", old.to_path_buf()), ("group-b", other.clone())] {
        let row = WorkspaceRow {
            kind: WORKSPACE_KIND_COMPOSITE.to_owned(),
            ..workspace(uuid, &root)
        };
        workspace_upsert(&conn, &row).unwrap();
    }
    conn.execute(
        "INSERT INTO workspace_member(
           composite_uuid,member_uuid,member_path,member_name,
           role_description,is_primary,position
         ) VALUES('group-a','ws-x',?1,'member','',1,0)",
        [text(old)],
    )
    .unwrap();
    for (id, stored) in [
        ("out-in", old.join("out").join("a.txt")),
        ("out-off", other.join("b.txt")),
    ] {
        conn.execute(
            "INSERT INTO output(
               id,idempotency_key,workspace_uuid,thread_id,file_name,stored_path,
               file_size,source,\"primary\",created_at
             ) VALUES(?1,?1,'ws-x','thread-1','f',?2,1,'test',0,1)",
            params![id, text(&stored)],
        )
        .unwrap();
    }
    for (id, cwd) in [("h-in", old.join("sub")), ("h-off", other.clone())] {
        conn.execute(
            "INSERT INTO terminal_command_history(
               id,shell_id,workspace_uuid,command,cwd,exit_code,created_at_ms
             ) VALUES(?1,'shell','ws-x','ls',?2,0,1)",
            params![id, text(&cwd)],
        )
        .unwrap();
    }
    write_marker(fx.new_dir.path(), "ws-x").unwrap();
    fx
}

fn one(conn: &Connection, sql: &str) -> String {
    conn.query_row(sql, [], |row| row.get::<_, String>(0))
        .unwrap()
}

fn plan_for(fx: &Fixture) -> WorkspaceReconcilePlan {
    workspace_relocate_dry_run(fx.user_root.path(), "ws-x", fx.new_dir.path().into()).unwrap()
}

#[test]
fn move_rewrites_member_composite_output_and_terminal_paths_together() {
    let fx = fixture();
    let plan = plan_for(&fx);
    let new_root = PathBuf::from(&plan.canonical_path);

    let applied = workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap();

    let summary = applied.result.relocated.unwrap();
    assert_eq!(
        summary.rewritten,
        WorkspaceRelocateRewritten {
            members: 1,
            composite_roots: 1,
            outputs: 1,
            terminal_history: 1,
            ..Default::default()
        }
    );
    assert_eq!(Path::new(&summary.new_path), new_root);
    let conn = open_user_db(fx.user_root.path()).unwrap();
    let member = one(&conn, "SELECT member_path FROM workspace_member");
    assert_eq!(Path::new(&member), new_root);
    let group_a = workspace_get(&conn, "group-a").unwrap().unwrap();
    assert_eq!(group_a.path, new_root);
    let group_b = workspace_get(&conn, "group-b").unwrap().unwrap();
    assert_eq!(
        group_b.path,
        fx.user_root.path().join(OTHER_ROOT),
        "别的根不动"
    );
    let stored = one(&conn, "SELECT stored_path FROM output WHERE id='out-in'");
    assert_eq!(Path::new(&stored), new_root.join("out").join("a.txt"));
    let untouched = one(&conn, "SELECT stored_path FROM output WHERE id='out-off'");
    assert_eq!(
        Path::new(&untouched),
        fx.user_root.path().join(OTHER_ROOT).join("b.txt")
    );
    let cwd = one(
        &conn,
        "SELECT cwd FROM terminal_command_history WHERE id='h-in'",
    );
    assert_eq!(Path::new(&cwd), new_root.join("sub"));
    let pending = runtime_get(&conn, &relocate_db::pending_key("ws-x"))
        .unwrap()
        .expect("pending key written in the same transaction");
    let pending: relocate_db::PendingRelocation = serde_json::from_str(&pending).unwrap();
    assert_eq!(Path::new(&pending.new_root), new_root);
    assert_eq!(Path::new(&pending.old_root), fx.old_dir.path());
}

#[test]
fn restore_archived_clears_the_archive_only_when_asked() {
    for restore in [false, true] {
        let fx = fixture();
        let conn = open_user_db(fx.user_root.path()).unwrap();
        workspace_set_archived_at(&conn, "ws-x", Some("2025-01-01T00:00:00Z")).unwrap();
        drop(conn);
        let plan = plan_for(&fx);
        assert!(plan.target.as_ref().unwrap().archived_at.is_some());

        let applied = workspace_reconcile_apply_db(
            fx.user_root.path(),
            WorkspaceReconcileApplyRequest {
                restore_archived: restore,
                ..request(plan, true)
            },
        )
        .unwrap();

        assert_eq!(applied.archive_restored, restore);
        let conn = open_user_db(fx.user_root.path()).unwrap();
        let row = workspace_get(&conn, "ws-x").unwrap().unwrap();
        assert_eq!(row.archived_at.is_none(), restore);
    }
}

#[test]
fn a_failed_rewrite_rolls_back_every_path_and_the_pending_key() {
    let fx = fixture();
    let conn = open_user_db(fx.user_root.path()).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER inject_relocate_failure \
         BEFORE UPDATE OF cwd ON terminal_command_history \
         BEGIN SELECT RAISE(ABORT, 'injected relocate failure'); END;",
    )
    .unwrap();
    drop(conn);
    let plan = plan_for(&fx);

    let error = workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap_err();

    assert!(error.to_string().contains("injected relocate failure"));
    let conn = open_user_db(fx.user_root.path()).unwrap();
    let row = workspace_get(&conn, "ws-x").unwrap().unwrap();
    assert_eq!(row.path, fx.old_dir.path());
    let member = one(&conn, "SELECT member_path FROM workspace_member");
    assert_eq!(Path::new(&member), fx.old_dir.path());
    let stored = one(&conn, "SELECT stored_path FROM output WHERE id='out-in'");
    assert_eq!(
        Path::new(&stored),
        fx.old_dir.path().join("out").join("a.txt")
    );
    assert!(runtime_get(&conn, &relocate_db::pending_key("ws-x"))
        .unwrap()
        .is_none());
}
