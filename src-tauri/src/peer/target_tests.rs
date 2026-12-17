use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

use super::{resolve, resolve_for_thread, CANDIDATES_MAX, GLOBAL_WORKSPACE};
use crate::peer::types::codes;
use crate::storage::db::open_user_db;

fn setup(projects: &[(&str, &str)]) -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for (uuid, name) in projects {
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES (?1, 'D:/' || ?1, ?2, '1', '1')",
            rusqlite::params![uuid, name],
        )
        .unwrap();
    }
    (dir, conn)
}

const PROJECTS: &[(&str, &str)] = &[("ws-a", "Alpha"), ("ws-b", "报表"), ("ws-c", "alpha ")];

#[test]
fn blank_or_missing_inherits_the_source_project() {
    let (_dir, conn) = setup(PROJECTS);
    for requested in [None, Some(""), Some("   ")] {
        let target = resolve(&conn, Some("ws-a"), requested).unwrap();
        assert_eq!(target.workspace_uuid(), Some("ws-a"));
        assert_eq!(target.workspace.as_ref().unwrap().name, "Alpha");
        assert!(!target.cross_project);
    }
    let global = resolve(&conn, None, None).unwrap();
    assert_eq!(global.workspace, None);
    assert!(!global.cross_project);
}

#[test]
fn global_sentinel_targets_global() {
    let (_dir, conn) = setup(PROJECTS);
    let target = resolve(&conn, Some("ws-a"), Some(GLOBAL_WORKSPACE)).unwrap();
    assert_eq!(target.workspace, None);
    assert!(target.cross_project);
    assert_eq!(target.source.unwrap().name, "Alpha");
}

#[test]
fn uuid_wins_then_exact_name_then_case_insensitive_name() {
    let (_dir, conn) = setup(PROJECTS);
    assert_eq!(
        resolve(&conn, None, Some("ws-b")).unwrap().workspace_uuid(),
        Some("ws-b")
    );
    // 精确名命中一个就用它，不因忽略大小写还有 "alpha " 而判成重名。
    assert_eq!(
        resolve(&conn, None, Some("Alpha"))
            .unwrap()
            .workspace_uuid(),
        Some("ws-a")
    );
    assert_eq!(
        resolve(&conn, None, Some(" 报表 "))
            .unwrap()
            .workspace_uuid(),
        Some("ws-b"),
        "surrounding whitespace in the request is ignored"
    );
    let error = resolve(&conn, None, Some("ALPHA")).unwrap_err();
    assert_eq!(error.code, codes::WORKSPACE_AMBIGUOUS);
    assert_eq!(error.candidates.len(), 2);
}

#[test]
fn not_found_lists_candidates_without_paths_and_caps_them() {
    let many: Vec<(String, String)> = (0..CANDIDATES_MAX + 5)
        .map(|index| (format!("ws-{index}"), format!("项目{index}")))
        .collect();
    let refs: Vec<(&str, &str)> = many
        .iter()
        .map(|(uuid, name)| (uuid.as_str(), name.as_str()))
        .collect();
    let (_dir, conn) = setup(&refs);
    let error = resolve(&conn, None, Some("没有这个")).unwrap_err();
    assert_eq!(error.code, codes::WORKSPACE_NOT_FOUND);
    assert_eq!(error.candidates.len(), CANDIDATES_MAX);
    let json = serde_json::to_value(&error.candidates[0]).unwrap();
    let mut keys: Vec<&str> = json
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        ["name", "uuid"],
        "candidates expose only name and uuid"
    );
}

#[test]
fn a_deleted_source_project_still_compares_by_uuid() {
    let (_dir, conn) = setup(PROJECTS);
    let target = resolve(&conn, Some("ws-gone"), None).unwrap();
    assert_eq!(target.workspace_uuid(), Some("ws-gone"));
    assert!(!target.cross_project);
}

#[test]
fn resolve_for_thread_requires_a_visible_sender() {
    let (_dir, conn) = setup(PROJECTS);
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, is_hidden, workspace_uuid) \
         VALUES ('t', 't', '{}', 0, 0, 'ws-b'), ('h', 'h', '{}', 0, 1, NULL)",
        [],
    )
    .unwrap();
    let target = resolve_for_thread(&conn, "t", Some("Alpha")).unwrap();
    assert_eq!(target.source.unwrap().uuid, "ws-b");
    assert!(target.cross_project);
    assert_eq!(
        resolve_for_thread(&conn, "h", None).unwrap_err().code,
        codes::THREAD_NOT_FOUND
    );
}
