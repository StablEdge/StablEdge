//! Worker 读 Blob 的作用域：同插件界面 Blob 可分块读；其他插件、同插件其他 Worker 的
//! Blob 读不到；Worker 仍删不掉界面 Blob。编辑器会话文档 blob 的拒读见 `editor_surface_tests`。

use super::worker_tests::service;
use super::*;

const PLUGIN_ID: &str = "example.plugin";
const OTHER_PLUGIN_ID: &str = "other.plugin";
const UI_WORKSPACE_ID: &str = "workspace";
const UI_BLOB_ID: &str = "0123456789abcdef0123456789abcdef";
const OTHER_UI_BLOB_ID: &str = "fedcba9876543210fedcba9876543210";
const UI_BYTES: &[u8] = b"ui stored payload";

/// 落盘后直接写行，等价于界面 `storage.blob.put` 的结果；不为测试放宽 `store_blob` 的可见性。
fn insert_ui_blob(
    service: &PluginWorkspaceService,
    plugin_id: &str,
    blob_id: &str,
) -> std::path::PathBuf {
    let path = layout::plugin_blob_path(&service.blob_root(), plugin_id, blob_id).expect("path");
    std::fs::create_dir_all(path.parent().expect("parent")).expect("blob dir");
    std::fs::write(&path, UI_BYTES).expect("blob file");
    let conn = crate::storage::db::open_user_db(&service.user_root()).expect("db");
    conn.execute(
        "INSERT INTO plugin_blob(plugin_id,workspace_id,blob_id,media_type,filename,\
         size_bytes,created_at) VALUES(?1,?2,?3,'text/plain','payload.txt',?4,1)",
        rusqlite::params![plugin_id, UI_WORKSPACE_ID, blob_id, UI_BYTES.len() as i64],
    )
    .expect("blob row");
    path
}

fn register_other_plugin(service: &PluginWorkspaceService) {
    let conn = crate::storage::db::open_user_db(&service.user_root()).expect("db");
    conn.execute(
        "INSERT INTO plugin_registry (
             plugin_id, version, source, status, manifest_json, package_hash,
             signature, permissions_json, installed_at, updated_at
         ) VALUES (?1, '1.0.0', 'test', 'enabled', '{}', '', '', '[]', 1, 1)",
        [OTHER_PLUGIN_ID],
    )
    .expect("registry");
}

fn blob_rows(service: &PluginWorkspaceService, plugin_id: &str, blob_id: &str) -> i64 {
    let conn = crate::storage::db::open_user_db(&service.user_root()).expect("db");
    conn.query_row(
        "SELECT COUNT(*) FROM plugin_blob WHERE plugin_id=?1 AND blob_id=?2",
        [plugin_id, blob_id],
        |row| row.get(0),
    )
    .expect("count")
}

#[test]
fn worker_reads_ui_blob_of_same_plugin_in_chunks() {
    let (_root, service) = service();
    insert_ui_blob(&service, PLUGIN_ID, UI_BLOB_ID);
    let (first, eof) = service
        .worker_blob_read(PLUGIN_ID, "sync", UI_BLOB_ID, 0, 2)
        .expect("first chunk");
    assert_eq!(first, b"ui");
    assert!(!eof);
    let (rest, eof) = service
        .worker_blob_read(PLUGIN_ID, "sync", UI_BLOB_ID, 2, MAX_WORKER_BLOB_READ_BYTES)
        .expect("rest");
    assert_eq!(rest, &UI_BYTES[2..]);
    assert!(eof);
    let (whole, eof) = service
        .worker_blob_read(PLUGIN_ID, "other", UI_BLOB_ID, 0, UI_BYTES.len() as u64)
        .expect("any worker of the plugin");
    assert_eq!(whole, UI_BYTES);
    assert!(eof);
}

#[test]
fn worker_cannot_read_blobs_of_another_plugin() {
    let (_root, service) = service();
    register_other_plugin(&service);
    insert_ui_blob(&service, OTHER_PLUGIN_ID, OTHER_UI_BLOB_ID);
    let worker_blob = service
        .blob_import_bytes_for_worker(
            OTHER_PLUGIN_ID,
            "sync",
            b"other plugin response",
            Some("response.txt"),
            Some("text/plain"),
        )
        .expect("other plugin worker blob");
    for blob_id in [OTHER_UI_BLOB_ID, worker_blob.blob_id.as_str()] {
        assert!(matches!(
            service.worker_blob_read(PLUGIN_ID, "sync", blob_id, 0, 5),
            Err(PluginWorkspaceError::NotFound)
        ));
    }
}

#[test]
fn worker_cannot_read_blob_of_another_worker_even_with_prefix_id() {
    let (_root, service) = service();
    let blob = service
        .blob_import_bytes_for_worker(
            PLUGIN_ID,
            "sync",
            b"sync worker response",
            Some("response.txt"),
            Some("text/plain"),
        )
        .expect("import");
    for worker_id in ["other", "syn", "sync2"] {
        assert!(matches!(
            service.worker_blob_read(PLUGIN_ID, worker_id, &blob.blob_id, 0, 5),
            Err(PluginWorkspaceError::NotFound)
        ));
    }
}

#[test]
fn worker_still_cannot_delete_ui_blob() {
    let (_root, service) = service();
    let path = insert_ui_blob(&service, PLUGIN_ID, UI_BLOB_ID);
    assert!(matches!(
        service.worker_blob_delete(PLUGIN_ID, "sync", UI_BLOB_ID),
        Err(PluginWorkspaceError::NotFound)
    ));
    assert_eq!(blob_rows(&service, PLUGIN_ID, UI_BLOB_ID), 1);
    assert!(path.exists());
}

#[test]
fn worker_scope_prefix_never_matches_manifest_workspace_ids() {
    assert!(is_worker_blob_scope(&worker_blob_scope("sync")));
    assert!(!is_worker_blob_scope(UI_WORKSPACE_ID));
    assert!(!is_worker_blob_scope("worker"));
}
