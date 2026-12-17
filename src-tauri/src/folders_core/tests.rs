//! 分组读写：规范化、上限、显示顺序、重排、删组回根层、移动的各种拒绝、懒清理。
//! 连带清理、广播与前端对拍在 `host_tests.rs`。

use rusqlite::Connection;
use tempfile::{tempdir, TempDir};

use super::constants::{
    DEFAULT_FOLDER_COLOR, DEFAULT_FOLDER_ICON, MAX_FOLDERS_PER_WORKSPACE, MAX_FOLDER_NAME_CHARS,
};
use super::store;
use super::types::{FolderCreate, FolderError, FolderPatch, Missing};
use crate::storage::db::open_user_db;

pub(super) const WS_A: &str = "ws-a";
pub(super) const WS_B: &str = "ws-b";
pub(super) const THREAD_A1: &str = "thread-a1";
pub(super) const THREAD_A2: &str = "thread-a2";
pub(super) const THREAD_B1: &str = "thread-b1";
pub(super) const THREAD_GLOBAL: &str = "thread-global";
const NOW: i64 = 1_000;

/// 两个项目、每个项目若干对话、一条全局对话。
pub(super) fn seeded_db() -> (TempDir, Connection) {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    for ws in [WS_A, WS_B] {
        conn.execute(
            "INSERT INTO workspace (uuid, path, name, created_at, last_opened_at) \
             VALUES (?1, ?1, ?1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [ws],
        )
        .unwrap();
    }
    for (id, ws) in [
        (THREAD_A1, Some(WS_A)),
        (THREAD_A2, Some(WS_A)),
        (THREAD_B1, Some(WS_B)),
        (THREAD_GLOBAL, None),
    ] {
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, created_at, workspace_uuid) \
             VALUES (?1, 't', '{}', 1, 1, ?2)",
            rusqlite::params![id, ws],
        )
        .unwrap();
    }
    (dir, conn)
}

fn input(ws: &str, name: &str) -> FolderCreate {
    FolderCreate {
        workspace_id: ws.to_owned(),
        name: name.to_owned(),
        ..FolderCreate::default()
    }
}

pub(super) fn create(conn: &Connection, ws: &str, id: &str) -> String {
    store::create(conn, &input(ws, id), id, NOW).unwrap().id
}

fn ids(conn: &Connection, ws: &str) -> Vec<String> {
    let snapshot = store::snapshot(conn, ws).unwrap();
    snapshot.folders.into_iter().map(|f| f.id).collect()
}

fn assignment_of(conn: &Connection, ws: &str, thread: &str) -> Option<String> {
    store::snapshot(conn, ws)
        .unwrap()
        .assignments
        .into_iter()
        .find(|a| a.thread_id == thread)
        .map(|a| a.folder_id)
}

fn raw_mapping_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM thread_folder", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn names_are_trimmed_truncated_and_empty_is_rejected() {
    let (_dir, conn) = seeded_db();
    let long = "x".repeat(MAX_FOLDER_NAME_CHARS + 1);
    let folder = store::create(&conn, &input(WS_A, &format!("  {long}  ")), "f-1", NOW).unwrap();
    assert_eq!(folder.name.chars().count(), MAX_FOLDER_NAME_CHARS);
    let empty = store::create(&conn, &input(WS_A, "   "), "f-2", NOW);
    assert!(matches!(empty, Err(FolderError::NameInvalid)));
    let rename = FolderPatch {
        name: Some(" ".to_owned()),
        ..FolderPatch::default()
    };
    let renamed = store::update(&conn, "f-1", &rename, NOW);
    assert!(matches!(renamed, Err(FolderError::NameInvalid)));
}

#[test]
fn unknown_icon_and_color_fall_back_on_create_and_are_ignored_on_update() {
    let (_dir, conn) = seeded_db();
    let created = FolderCreate {
        icon: Some("blue".to_owned()),
        color: Some("blue".to_owned()),
        ..input(WS_A, "a")
    };
    let folder = store::create(&conn, &created, "f-1", NOW).unwrap();
    assert_eq!(folder.icon, DEFAULT_FOLDER_ICON);
    assert_eq!(folder.color, DEFAULT_FOLDER_COLOR);
    let patch = FolderPatch {
        icon: Some("rocket".to_owned()),
        color: Some("magenta".to_owned()),
        ..FolderPatch::default()
    };
    let (updated, changed) = store::update(&conn, "f-1", &patch, NOW).unwrap();
    assert!(changed);
    assert_eq!(updated.icon, "rocket");
    assert_eq!(updated.color, DEFAULT_FOLDER_COLOR);
}

#[test]
fn the_folder_past_the_limit_is_rejected_and_missing_projects_are_not_found() {
    let (_dir, conn) = seeded_db();
    for index in 0..MAX_FOLDERS_PER_WORKSPACE {
        create(&conn, WS_A, &format!("f-{index}"));
    }
    let over = store::create(&conn, &input(WS_A, "over"), "f-over", NOW);
    assert!(matches!(over, Err(FolderError::LimitExceeded)));
    let other = store::create(&conn, &input("ws-missing", "x"), "f-x", NOW);
    assert!(matches!(
        other,
        Err(FolderError::NotFound(Missing::Workspace))
    ));
}

#[test]
fn pinned_folders_come_first_then_position() {
    let (_dir, conn) = seeded_db();
    for id in ["f-1", "f-2", "f-3"] {
        create(&conn, WS_A, id);
    }
    let pin = FolderPatch {
        pinned: Some(true),
        ..FolderPatch::default()
    };
    store::update(&conn, "f-3", &pin, NOW).unwrap();
    assert_eq!(ids(&conn, WS_A), ["f-3", "f-1", "f-2"]);
    let (_, changed) = store::update(&conn, "f-3", &pin, NOW).unwrap();
    assert!(!changed, "already pinned is a no-op");
}

#[test]
fn reorder_is_stable_and_rejects_foreign_or_duplicate_ids() {
    let (_dir, conn) = seeded_db();
    for id in ["f-1", "f-2", "f-3"] {
        create(&conn, WS_A, id);
    }
    let b = create(&conn, WS_B, "f-b");
    let changed = store::reorder(&conn, WS_A, &["f-3".to_owned()], NOW).unwrap();
    assert!(changed);
    assert_eq!(ids(&conn, WS_A), ["f-3", "f-1", "f-2"]);
    let again = store::reorder(&conn, WS_A, &["f-3".to_owned()], NOW).unwrap();
    assert!(!again);
    let foreign = store::reorder(&conn, WS_A, &[b], NOW);
    assert!(matches!(foreign, Err(FolderError::ReorderMismatch)));
    let dup = store::reorder(&conn, WS_A, &["f-1".to_owned(), "f-1".to_owned()], NOW);
    assert!(matches!(dup, Err(FolderError::ReorderMismatch)));
    assert_eq!(ids(&conn, WS_A), ["f-3", "f-1", "f-2"]);
}

#[test]
fn deleting_a_folder_moves_its_threads_back_to_the_root() {
    let (_dir, conn) = seeded_db();
    let folder = create(&conn, WS_A, "f-1");
    store::move_thread(&conn, THREAD_A1, Some(&folder), NOW).unwrap();
    assert_eq!(store::delete(&conn, &folder).unwrap(), WS_A);
    assert!(ids(&conn, WS_A).is_empty());
    assert_eq!(assignment_of(&conn, WS_A, THREAD_A1), None);
    assert_eq!(raw_mapping_count(&conn), 0);
    let gone = store::delete(&conn, &folder);
    assert!(matches!(gone, Err(FolderError::NotFound(Missing::Folder))));
}

#[test]
fn move_rejects_global_cross_project_and_missing_threads() {
    let (_dir, conn) = seeded_db();
    let folder = create(&conn, WS_A, "f-1");
    let global = store::move_thread(&conn, THREAD_GLOBAL, Some(&folder), NOW);
    assert!(matches!(global, Err(FolderError::ThreadNotInProject)));
    let cross = store::move_thread(&conn, THREAD_B1, Some(&folder), NOW);
    assert!(matches!(cross, Err(FolderError::NotFound(Missing::Folder))));
    let missing = store::move_thread(&conn, "thread-missing", Some(&folder), NOW);
    assert!(matches!(
        missing,
        Err(FolderError::NotFound(Missing::Thread))
    ));
    // 全局对话移出分组：本来就不在分组里，目标状态已满足。
    let out = store::move_thread(&conn, THREAD_GLOBAL, None, NOW).unwrap();
    assert_eq!(out, (String::new(), false));
}

#[test]
fn move_in_and_out_reports_whether_anything_changed() {
    let (_dir, conn) = seeded_db();
    let folder = create(&conn, WS_A, "f-1");
    let first = store::move_thread(&conn, THREAD_A1, Some(&folder), NOW).unwrap();
    assert_eq!(first, (WS_A.to_owned(), true));
    let again = store::move_thread(&conn, THREAD_A1, Some(&folder), NOW).unwrap();
    assert_eq!(again, (WS_A.to_owned(), false));
    assert_eq!(assignment_of(&conn, WS_A, THREAD_A1), Some(folder));
    let out = store::move_thread(&conn, THREAD_A1, None, NOW).unwrap();
    assert_eq!(out, (WS_A.to_owned(), true));
    assert_eq!(assignment_of(&conn, WS_A, THREAD_A1), None);
}

#[test]
fn stale_mappings_are_hidden_on_read_and_pruned_on_the_next_write() {
    let (_dir, conn) = seeded_db();
    let folder = create(&conn, WS_A, "f-1");
    store::move_thread(&conn, THREAD_A1, Some(&folder), NOW).unwrap();
    store::move_thread(&conn, THREAD_A2, Some(&folder), NOW).unwrap();
    // 对话换了项目、分组被外部删掉：两条归属都已失效。
    conn.execute(
        "UPDATE thread SET workspace_uuid = ?1 WHERE id = ?2",
        [WS_B, THREAD_A1],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO thread_folder (thread_id, folder_id, updated_at) VALUES (?1, 'f-stale', 1)",
        [THREAD_B1],
    )
    .unwrap();
    let visible = store::snapshot(&conn, WS_A).unwrap().assignments;
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].thread_id, THREAD_A2);
    assert_eq!(raw_mapping_count(&conn), 3);
    create(&conn, WS_B, "f-b");
    assert_eq!(raw_mapping_count(&conn), 1);
}
