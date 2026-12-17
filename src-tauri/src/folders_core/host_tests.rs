//! 分组的连带清理、广播、宿主未就绪，以及与前端键表 / 上限的对拍（从 `tests.rs` 拆出守行数）。

use std::sync::Arc;

use rusqlite::Connection;
use serde_json::json;

use super::constants::{
    DEFAULT_FOLDER_COLOR, DEFAULT_FOLDER_ICON, FOLDERS_CHANGED, FOLDER_COLOR_KEYS,
    FOLDER_ICON_KEYS, HOST_EVENTS, MAX_FOLDERS_PER_WORKSPACE, MAX_FOLDER_NAME_CHARS,
};
use super::store;
use super::tests::{create, seeded_db, THREAD_A1, THREAD_B1, WS_A, WS_B};
use super::{notify_changed, purge_thread, purge_workspace};
use crate::host::events::EmitTarget;
use crate::host::test_support::{install_loopback, LoopbackEvents};

const NOW: i64 = 1_000;
const APPEARANCE_TSX: &str =
    include_str!("../../../src/features/chat/sidebarFolders/sidebarFolderAppearance.tsx");
const STORE_TS: &str =
    include_str!("../../../src/features/chat/sidebarFolders/sidebarFolderStore.ts");

fn ids(conn: &Connection, ws: &str) -> Vec<String> {
    let snapshot = store::snapshot(conn, ws).unwrap();
    snapshot.folders.into_iter().map(|f| f.id).collect()
}

fn raw_mapping_count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM thread_folder", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn purge_thread_and_workspace_clear_their_rows() {
    let (_dir, conn) = seeded_db();
    let a = create(&conn, WS_A, "f-a");
    let b = create(&conn, WS_B, "f-b");
    store::move_thread(&conn, THREAD_A1, Some(&a), NOW).unwrap();
    store::move_thread(&conn, THREAD_B1, Some(&b), NOW).unwrap();
    purge_thread(&conn, THREAD_A1).unwrap();
    assert_eq!(raw_mapping_count(&conn), 1);
    assert!(purge_workspace(&conn, WS_B).unwrap());
    assert!(!purge_workspace(&conn, WS_B).unwrap());
    assert!(ids(&conn, WS_B).is_empty());
    assert_eq!(raw_mapping_count(&conn), 0);
    assert_eq!(ids(&conn, WS_A), [a]);
}

#[test]
fn purges_are_no_ops_without_the_tables() {
    let conn = Connection::open_in_memory().unwrap();
    purge_thread(&conn, THREAD_A1).unwrap();
    assert!(!purge_workspace(&conn, WS_A).unwrap());
}

#[test]
fn notify_emits_folders_changed_for_projects_only() {
    let events = Arc::new(LoopbackEvents::default());
    let _host = install_loopback(events.clone());
    let ctx = crate::host::context().unwrap();
    notify_changed(ctx, WS_A);
    notify_changed(ctx, "");
    assert_eq!(
        events.sent(),
        vec![(
            EmitTarget::All,
            FOLDERS_CHANGED.to_owned(),
            json!({ "workspace_id": WS_A }),
        )]
    );
}

#[test]
fn the_event_is_exported_to_codegen_and_does_not_clash_with_other_host_events() {
    use crate::ipc::constants::{events, thread_events};
    assert_eq!(HOST_EVENTS, &[("FOLDERS_CHANGED", FOLDERS_CHANGED)]);
    let others = events::ALL.iter().chain(thread_events::ALL);
    for &(name, value) in HOST_EVENTS {
        assert!(others.clone().all(|&(n, v)| n != name && v != value));
    }
}

#[tokio::test]
async fn ops_report_not_ready_before_the_host_state_exists() {
    let events = Arc::new(LoopbackEvents::default());
    let _host = install_loopback(events);
    let ctx = crate::host::context().unwrap();
    let listed = super::list(ctx, WS_A).await;
    assert!(matches!(listed, Err(super::FolderError::NotReady(_))));
}

#[test]
fn key_tables_and_limits_match_the_frontend() {
    for key in FOLDER_ICON_KEYS {
        assert!(
            APPEARANCE_TSX.contains(&format!("\n  {key}: solidIcon(")),
            "{key}"
        );
    }
    for key in FOLDER_COLOR_KEYS {
        assert!(
            APPEARANCE_TSX.contains(&format!("\n  {key}: \"text-")),
            "{key}"
        );
    }
    assert_eq!(
        APPEARANCE_TSX.matches(": solidIcon(").count(),
        FOLDER_ICON_KEYS.len()
    );
    let default_icon = format!("_ICON: SidebarFolderIconKey = \"{DEFAULT_FOLDER_ICON}\"");
    let default_color = format!("_COLOR: SidebarFolderColorKey = \"{DEFAULT_FOLDER_COLOR}\"");
    assert!(APPEARANCE_TSX.contains(&default_icon));
    assert!(APPEARANCE_TSX.contains(&default_color));
    assert!(STORE_TS.contains(&format!("MAX_LENGTH = {MAX_FOLDER_NAME_CHARS};")));
    assert!(STORE_TS.contains(&format!("PER_WORKSPACE = {MAX_FOLDERS_PER_WORKSPACE};")));
}
