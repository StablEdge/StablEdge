//! 旧分组导入：只导一次、同 id 不覆盖、超上限截断、归属只认同项目、空导入也写标记、两条连接并发
//! 只有一条导进去。

use super::constants::{DEFAULT_FOLDER_COLOR, MAX_FOLDERS_PER_WORKSPACE};
use super::import::import;
use super::store;
use super::tests::{create, seeded_db, THREAD_A1, THREAD_A2, THREAD_B1, WS_A, WS_B};
use super::types::FolderImportEntry;
use crate::storage::db::open_user_db;

const NOW: i64 = 2_000;

fn entry(ws: &str, id: &str, threads: &[&str]) -> FolderImportEntry {
    FolderImportEntry {
        workspace_id: ws.to_owned(),
        id: id.to_owned(),
        name: id.to_owned(),
        icon: None,
        color: None,
        pinned: None,
        thread_ids: threads.iter().map(|t| (*t).to_owned()).collect(),
    }
}

fn folder_ids(conn: &rusqlite::Connection, ws: &str) -> Vec<String> {
    let snapshot = store::snapshot(conn, ws).unwrap();
    snapshot.folders.into_iter().map(|f| f.id).collect()
}

#[test]
fn imports_once_and_the_second_call_returns_zero() {
    let (_dir, conn) = seeded_db();
    let entries = vec![
        entry(WS_A, "folder-1", &[THREAD_A1]),
        entry(WS_A, "folder-2", &[]),
    ];
    let first = import(&conn, &entries, NOW).unwrap();
    assert_eq!(first.imported, 2);
    assert_eq!(first.workspaces.into_iter().collect::<Vec<_>>(), [WS_A]);
    assert_eq!(folder_ids(&conn, WS_A), ["folder-1", "folder-2"]);
    let second = import(&conn, &[entry(WS_A, "folder-3", &[])], NOW).unwrap();
    assert_eq!(second.imported, 0);
    assert!(second.workspaces.is_empty());
    assert_eq!(folder_ids(&conn, WS_A), ["folder-1", "folder-2"]);
}

#[test]
fn an_empty_import_still_sets_the_mark() {
    let (_dir, conn) = seeded_db();
    assert_eq!(import(&conn, &[], NOW).unwrap().imported, 0);
    let later = import(&conn, &[entry(WS_A, "folder-1", &[])], NOW).unwrap();
    assert_eq!(later.imported, 0);
    assert!(folder_ids(&conn, WS_A).is_empty());
}

#[test]
fn existing_ids_are_not_overwritten() {
    let (_dir, conn) = seeded_db();
    create(&conn, WS_A, "folder-1");
    let mut renamed = entry(WS_A, "folder-1", &[THREAD_A1]);
    renamed.name = "renamed".to_owned();
    let outcome = import(&conn, &[renamed], NOW).unwrap();
    assert_eq!(outcome.imported, 0);
    let folder = store::read_folder(&conn, "folder-1").unwrap().unwrap();
    assert_eq!(folder.name, "folder-1");
    // 分组已在且在同一项目：归属照样导进来。
    let snapshot = store::snapshot(&conn, WS_A).unwrap();
    assert_eq!(snapshot.assignments.len(), 1);
}

#[test]
fn folders_over_the_limit_are_truncated() {
    let (_dir, conn) = seeded_db();
    let entries: Vec<_> = (0..=MAX_FOLDERS_PER_WORKSPACE)
        .map(|index| entry(WS_A, &format!("folder-{index:02}"), &[]))
        .collect();
    let outcome = import(&conn, &entries, NOW).unwrap();
    assert_eq!(outcome.imported as usize, MAX_FOLDERS_PER_WORKSPACE);
    let ids = folder_ids(&conn, WS_A);
    assert_eq!(ids.len(), MAX_FOLDERS_PER_WORKSPACE);
    assert_eq!(ids.first().map(String::as_str), Some("folder-00"));
}

#[test]
fn assignments_only_land_when_folder_and_thread_share_the_project() {
    let (_dir, conn) = seeded_db();
    let entries = vec![
        entry(WS_A, "folder-a", &[THREAD_A1, THREAD_B1, "thread-missing"]),
        entry("ws-missing", "folder-x", &[THREAD_A2]),
    ];
    let outcome = import(&conn, &entries, NOW).unwrap();
    assert_eq!(outcome.imported, 1);
    let a = store::snapshot(&conn, WS_A).unwrap().assignments;
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].thread_id, THREAD_A1);
    assert!(store::snapshot(&conn, WS_B).unwrap().assignments.is_empty());
    assert!(store::read_folder(&conn, "folder-x").unwrap().is_none());
}

#[test]
fn legacy_values_are_normalized() {
    let (_dir, conn) = seeded_db();
    let mut legacy = entry(WS_A, "folder-1", &[]);
    legacy.name = "   ".to_owned();
    legacy.color = Some("blue".to_owned());
    legacy.icon = Some("rocket".to_owned());
    legacy.pinned = Some(true);
    import(&conn, &[legacy], NOW).unwrap();
    let folder = store::read_folder(&conn, "folder-1").unwrap().unwrap();
    assert_eq!(folder.name, "folder-1");
    assert_eq!(folder.color, DEFAULT_FOLDER_COLOR);
    assert_eq!(folder.icon, "rocket");
    assert!(folder.pinned);
}

#[test]
fn concurrent_imports_from_two_connections_only_import_once() {
    let (dir, conn) = seeded_db();
    drop(conn);
    let entries = vec![entry(WS_A, "folder-1", &[]), entry(WS_A, "folder-2", &[])];
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let root = dir.path().to_path_buf();
            let entries = entries.clone();
            std::thread::spawn(move || {
                let conn = open_user_db(&root).unwrap();
                import(&conn, &entries, NOW).unwrap().imported
            })
        })
        .collect();
    let mut results: Vec<u32> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    results.sort_unstable();
    assert_eq!(results, [0, 2]);
    let conn = open_user_db(dir.path()).unwrap();
    assert_eq!(folder_ids(&conn, WS_A), ["folder-1", "folder-2"]);
}
