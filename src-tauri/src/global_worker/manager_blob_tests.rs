//! Worker 经宿主分发调 `host.blob.read` / `host.blob.delete` 访问同插件界面存的 Blob：
//! 授权行与 Worker 授权页（`plugin_worker_grant_permission`）写入的完全一致，未授权一律拒绝。

use super::tests::scoped_manager;
use super::*;
use crate::plugin::generated_worker_protocol::methods::{HOST_BLOB_DELETE, HOST_BLOB_READ};
use crate::plugin::host_permissions::{is_worker_grantable_permission, PERMISSION_STORAGE_BLOB};

const BLOB_PLUGIN_ID: &str = "example.blob-worker";
const BLOB_WORKER_ID: &str = "main";
/// 界面 Workspace 的普通 id，不带 Worker 作用域前缀。
const UI_WORKSPACE_ID: &str = "workspace";
const UI_BLOB_ID: &str = "0123456789abcdef0123456789abcdef";
const UI_BYTES: &[u8] = b"ui stored payload";
const FIRST_CHUNK_LEN: usize = 2;
const PERMISSION_DENIED: &str = "PLUGIN_WORKER_PERMISSION_DENIED";
const BLOB_NOT_FOUND: &str = "PLUGIN_WORKER_BLOB_NOT_FOUND";

fn register_blob_worker(root: &std::path::Path) {
    let manifest: crate::plugin::manifest::PluginManifest = serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": BLOB_PLUGIN_ID,
        "name": "Blob Worker",
        "version": "1.0.0",
        "minimum_app_version": "0.4.5",
        "workers": [{
            "id": BLOB_WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }],
        "requested_permissions": [
            { "permission": PERMISSION_STORAGE_BLOB, "worker": BLOB_WORKER_ID }
        ],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest");
    crate::plugin::registry::PluginRegistry::new(root.to_path_buf())
        .upsert(&manifest, "developer", "enabled", "hash", &[])
        .expect("register plugin");
}

/// 与命令 `plugin_worker_grant_permission` 同一道过滤、同样的行：授权页 scope 缺省时传 `{}`。
fn grant_storage_blob(root: &std::path::Path) {
    assert!(is_worker_grantable_permission(PERMISSION_STORAGE_BLOB));
    let conn = crate::storage::db::user_schema::open_user_db(root).expect("user db");
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
         ) VALUES (?1, ?2, ?3, '{}', 'sandbox', 1, 0)",
        rusqlite::params![BLOB_PLUGIN_ID, BLOB_WORKER_ID, PERMISSION_STORAGE_BLOB],
    )
    .expect("grant");
}

/// 落盘后直接写行，等价于界面 `storage.blob.put` 的结果；目录与宿主 `blob_root` 同一规则。
fn insert_ui_blob(root: &std::path::Path) -> std::path::PathBuf {
    let data_root = crate::security::UserConfig::load(root)
        .plugin_data_path
        .unwrap_or_else(|| root.join(crate::state::paths::PLUGINDATA));
    let path = crate::plugin::layout::plugin_blob_path(&data_root, BLOB_PLUGIN_ID, UI_BLOB_ID)
        .expect("blob path");
    std::fs::create_dir_all(path.parent().expect("parent")).expect("blob dir");
    std::fs::write(&path, UI_BYTES).expect("blob file");
    let conn = crate::storage::db::user_schema::open_user_db(root).expect("user db");
    conn.execute(
        "INSERT INTO plugin_blob(plugin_id,workspace_id,blob_id,media_type,filename,\
         size_bytes,created_at) VALUES(?1,?2,?3,'text/plain','payload.txt',?4,1)",
        rusqlite::params![
            BLOB_PLUGIN_ID,
            UI_WORKSPACE_ID,
            UI_BLOB_ID,
            UI_BYTES.len() as i64
        ],
    )
    .expect("blob row");
    path
}

fn ui_blob_rows(root: &std::path::Path) -> i64 {
    let conn = crate::storage::db::user_schema::open_user_db(root).expect("user db");
    conn.query_row(
        "SELECT COUNT(*) FROM plugin_blob WHERE plugin_id=?1 AND blob_id=?2",
        rusqlite::params![BLOB_PLUGIN_ID, UI_BLOB_ID],
        |row| row.get(0),
    )
    .expect("count")
}

async fn worker_blob_call(
    manager: &GlobalWorkerManager,
    method: &str,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let caller = crate::plugin_worker::types::WorkerCaller {
        plugin_id: BLOB_PLUGIN_ID.to_owned(),
        plugin_version: "1.0.0".to_owned(),
        worker_id: BLOB_WORKER_ID.to_owned(),
        worker_instance_id: "instance".to_owned(),
        workspace_id: None,
        workspace_instance_id: None,
        snapshot_version: None,
        skill_name: None,
        thread_id: None,
        stream_id: None,
        user_id: None,
        origin: Default::default(),
    };
    let request = rpc::WorkerHostRequest {
        jsonrpc: "2.0".to_owned(),
        id: Some("1".to_owned()),
        method: method.to_owned(),
        params,
    };
    let tokens = WorkerTokenBroker::default();
    host_calls::dispatch_host_request(Some((&tokens, &caller, manager, false)), &request).await
}

async fn read_chunk(
    manager: &GlobalWorkerManager,
    offset: usize,
    length: usize,
) -> Result<(Vec<u8>, bool), String> {
    let params = json!({ "blob_id": UI_BLOB_ID, "offset": offset, "length": length });
    let chunk = worker_blob_call(manager, HOST_BLOB_READ, params).await?;
    let data = chunk["data_base64"].as_str().expect("data_base64");
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, data)
        .expect("base64 chunk");
    Ok((bytes, chunk["eof"].as_bool().expect("eof")))
}

/// 未授权：同一请求在宿主分发处就被拒，界面 Blob 不会被读到。
#[tokio::test]
async fn worker_blob_read_of_ui_blob_requires_storage_blob_grant() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    register_blob_worker(dir.path());
    insert_ui_blob(dir.path());

    let denied = read_chunk(&manager, 0, UI_BYTES.len()).await.unwrap_err();
    assert_eq!(denied, PERMISSION_DENIED);
}

/// 授权页授予 `storage.blob` 后，Worker 能分块读同插件界面 Blob，eof 落在最后一块。
#[tokio::test]
async fn granted_worker_reads_ui_blob_in_chunks_through_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    register_blob_worker(dir.path());
    insert_ui_blob(dir.path());
    grant_storage_blob(dir.path());

    let (first, eof) = read_chunk(&manager, 0, FIRST_CHUNK_LEN)
        .await
        .expect("first chunk");
    assert_eq!(first, &UI_BYTES[..FIRST_CHUNK_LEN]);
    assert!(!eof);
    let (rest, eof) = read_chunk(&manager, FIRST_CHUNK_LEN, UI_BYTES.len())
        .await
        .expect("rest");
    assert_eq!(rest, &UI_BYTES[FIRST_CHUNK_LEN..]);
    assert!(eof);
}

/// 授权只放开读：`host.blob.delete` 删界面 Blob 仍报 NotFound，行与文件都还在。
#[tokio::test]
async fn granted_worker_still_cannot_delete_ui_blob_through_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let manager = scoped_manager(dir.path());
    register_blob_worker(dir.path());
    let path = insert_ui_blob(dir.path());
    grant_storage_blob(dir.path());

    let error = worker_blob_call(&manager, HOST_BLOB_DELETE, json!({ "blob_id": UI_BLOB_ID }))
        .await
        .unwrap_err();
    assert!(error.starts_with(BLOB_NOT_FOUND), "{error}");
    assert_eq!(ui_blob_rows(dir.path()), 1);
    assert!(path.exists());
}
