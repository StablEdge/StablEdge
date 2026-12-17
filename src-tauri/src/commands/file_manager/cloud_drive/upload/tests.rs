//! 上传：分片计划、5 GiB 上限、网关源路径越界拒绝、单次 / 分片 / 替换的请求形状（本地模拟服务）。

use super::transfer::{file_sha256, plan_chunks, replace_file, upload_file};
use super::*;
use crate::commands::file_manager::cloud_open::fetch::Session;
use crate::security::user_config::{AccessScope, UserConfig};
use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use axum::response::IntoResponse;
use axum::Router;
use serde_json::json;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use tempfile::tempdir;

const MIB: u64 = 1024 * 1024;
const TEST_TOKEN: &str = "test-token-not-real";
const TEST_DEVICE: &str = "device-1";
const MAX_TEST_BODY: usize = 1024 * 1024;

#[derive(Debug, Clone)]
struct Hit {
    method: String,
    path: String,
    idempotency_key: Option<String>,
    authorization: Option<String>,
    body: String,
}

#[derive(Clone, Default)]
struct Mock {
    responses: Arc<Mutex<VecDeque<(u16, serde_json::Value)>>>,
    hits: Arc<Mutex<Vec<Hit>>>,
}

async fn handle(mock: Mock, req: Request<Body>) -> axum::response::Response {
    let (parts, body) = req.into_parts();
    let method = parts.method.to_string();
    let path = parts.uri.path().to_string();
    let header = |name: &str| {
        parts
            .headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let idempotency_key = header("Idempotency-Key");
    let authorization = header("Authorization");
    let bytes = to_bytes(body, MAX_TEST_BODY).await.unwrap();
    mock.hits.lock().unwrap().push(Hit {
        method,
        path,
        idempotency_key,
        authorization,
        body: String::from_utf8_lossy(&bytes).to_string(),
    });
    let (status, body) = mock
        .responses
        .lock()
        .unwrap()
        .pop_front()
        .unwrap_or((500, json!({"code": 500, "message": "no response"})));
    (StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
}

async fn start(responses: Vec<(u16, serde_json::Value)>) -> (Session, Mock) {
    let mock = Mock::default();
    mock.responses.lock().unwrap().extend(responses);
    let shared = mock.clone();
    let app = Router::new().fallback(move |req: Request<Body>| handle(shared.clone(), req));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let session = Session {
        client: reqwest::Client::new(),
        base_url: format!("http://{addr}"),
        token: TEST_TOKEN.to_string(),
        device_id: TEST_DEVICE.to_string(),
    };
    (session, mock)
}

fn ok(data: serde_json::Value) -> (u16, serde_json::Value) {
    (200, json!({"code": 0, "message": "ok", "data": data}))
}

/// form-data 里 `name` 字段的文本值（测试只用短文本字段）。
fn form_value(body: &str, name: &str) -> Option<String> {
    let marker = format!("name=\"{name}\"\r\n\r\n");
    let start = body.find(&marker)? + marker.len();
    let end = body[start..].find("\r\n")?;
    Some(body[start..start + end].to_string())
}

#[test]
fn plan_chunks_covers_boundaries() {
    assert!(plan_chunks(0, UPLOAD_CHUNK_BYTES).is_empty());
    assert_eq!(
        plan_chunks(UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_BYTES),
        vec![(0, UPLOAD_CHUNK_BYTES)]
    );
    assert_eq!(
        plan_chunks(UPLOAD_CHUNK_BYTES + 1, UPLOAD_CHUNK_BYTES),
        vec![(0, UPLOAD_CHUNK_BYTES), (UPLOAD_CHUNK_BYTES, 1)]
    );
    assert_eq!(plan_chunks(MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES).len(), 640);
}

#[test]
fn constants_match_storage_contract() {
    assert_eq!(UPLOAD_CHUNK_BYTES, 8 * MIB);
    assert_eq!(MAX_UPLOAD_BYTES, 5 * 1024 * MIB);
}

#[test]
fn check_size_rejects_over_five_gib() {
    assert!(check_size(MAX_UPLOAD_BYTES).is_ok());
    let err = check_size(MAX_UPLOAD_BYTES + 1).expect_err("over limit");
    assert_eq!(err.code, codes::CLOUD_DRIVE_UPLOAD_TOO_LARGE);
    let serialized = SerializableError::from(err);
    assert_eq!(serialized.code, codes::CLOUD_DRIVE_UPLOAD_TOO_LARGE);
    assert!(!serialized.retryable);
}

#[test]
fn object_uuid_must_be_url_safe() {
    assert!(is_valid_object_uuid("0123456789abcdef"));
    assert!(is_valid_object_uuid("a1b2-c3"));
    assert!(!is_valid_object_uuid(""));
    assert!(!is_valid_object_uuid("../upload"));
    assert!(!is_valid_object_uuid("a?b=c"));
    assert!(!is_valid_object_uuid(&"a".repeat(65)));
}

fn restricted_guard(user_root: &Path, kb: &Path) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = kb.to_path_buf();
    config.workspace_paths = Vec::new();
    let mut guard = FileSecurityGuard::new(&config, user_root, &user_root.join("conversations"));
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    guard
}

#[test]
fn validate_source_rejects_paths_outside_workspace() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let kb = root.path().join("kb");
    std::fs::create_dir_all(&kb).unwrap();
    let inside = kb.join("report.txt");
    std::fs::write(&inside, b"ok").unwrap();
    let secret = outside.path().join("secret.txt");
    std::fs::write(&secret, b"no").unwrap();
    let guard = restricted_guard(root.path(), &kb);

    let resolved = validate_source(&guard, inside.to_str().unwrap(), "t-1").expect("inside");
    assert!(resolved.ends_with("report.txt"));

    let err = validate_source(&guard, secret.to_str().unwrap(), "t-1").expect_err("outside");
    assert!(matches!(err, SecurityError::PathTraversal(_)));
    let traversal = format!("{}/../secret.txt", kb.display());
    let err = validate_source(&guard, &traversal, "t-1").expect_err("dot-dot");
    assert!(matches!(err, SecurityError::PathTraversal(_)));
}

#[test]
fn validate_source_rejects_private_dirs_folders_and_missing_files() {
    let root = tempdir().unwrap();
    let kb = root.path().join("kb");
    std::fs::create_dir_all(kb.join(".stabledge")).unwrap();
    std::fs::write(kb.join(".stabledge").join("state.json"), b"{}").unwrap();
    std::fs::create_dir_all(kb.join("folder")).unwrap();
    let guard = restricted_guard(root.path(), &kb);

    let private = kb.join(".stabledge").join("state.json");
    let err = validate_source(&guard, private.to_str().unwrap(), "t-1").expect_err("private");
    assert!(matches!(err, SecurityError::PathTraversal(_)));
    let folder = kb.join("folder");
    let err = validate_source(&guard, folder.to_str().unwrap(), "t-1").expect_err("folder");
    assert!(matches!(err, SecurityError::Validation(_)));
    let missing = kb.join("missing.txt");
    let err = validate_source(&guard, missing.to_str().unwrap(), "t-1").expect_err("missing");
    assert!(matches!(err, SecurityError::PathNotFound(_)));
}

#[tokio::test]
async fn stat_source_reports_size_without_network() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("a.txt");
    std::fs::write(&file, b"hello").unwrap();
    let result = stat_source(&file).await.unwrap();
    assert_eq!(result.size_bytes, 5);
    assert_eq!(result.file_name, "a.txt");
    assert!(result.object.is_none());
}

#[tokio::test]
async fn single_upload_sends_file_hash_and_parent() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("note.md");
    std::fs::write(&file, b"# hi").unwrap();
    let object = json!({"uuid": "obj-1", "name": "note.md"});
    let (session, mock) = start(vec![ok(json!({"object": object, "deduplicated": true}))]).await;

    let result = upload_file(&session, &file, Some("parent-1"), UPLOAD_CHUNK_BYTES)
        .await
        .unwrap();
    assert_eq!(result.object, Some(object));
    assert!(result.deduplicated);

    let hits = mock.hits.lock().unwrap().clone();
    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    assert_eq!(
        (hit.method.as_str(), hit.path.as_str()),
        ("POST", "/api/v1/storage/upload")
    );
    assert_eq!(
        hit.authorization.as_deref(),
        Some("Bearer test-token-not-real")
    );
    assert!(hit.idempotency_key.is_none());
    let hash = file_sha256(&file).await.unwrap();
    assert_eq!(form_value(&hit.body, "file_hash"), Some(hash));
    assert_eq!(
        form_value(&hit.body, "parent_uuid").as_deref(),
        Some("parent-1")
    );
    assert!(form_value(&hit.body, "part_number").is_none());
    let lower = hit.body.to_ascii_lowercase();
    assert!(lower.contains("content-type: text/plain"), "md 分段带类型");
}

#[tokio::test]
async fn chunked_upload_reuses_idempotency_key_and_upload_id() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("big.bin");
    std::fs::write(&file, b"0123456789").unwrap();
    let uploading = json!({"status": "uploading", "upload_id": "up-1"});
    let done = json!({"status": "completed", "upload_id": "up-1", "object": {"uuid": "obj-2"}});
    let (session, mock) = start(vec![ok(uploading.clone()), ok(uploading), ok(done)]).await;

    let result = upload_file(&session, &file, None, 4).await.unwrap();
    assert_eq!(result.object, Some(json!({"uuid": "obj-2"})));
    assert_eq!(result.size_bytes, 10);

    let hits = mock.hits.lock().unwrap().clone();
    assert_eq!(hits.len(), 3);
    let key = hits[0].idempotency_key.clone().expect("key on first chunk");
    assert!(key.len() <= 160);
    for (index, hit) in hits.iter().enumerate() {
        assert_eq!(hit.idempotency_key.as_deref(), Some(key.as_str()));
        let part = (index + 1).to_string();
        assert_eq!(form_value(&hit.body, "part_number"), Some(part));
        assert_eq!(form_value(&hit.body, "total_parts").as_deref(), Some("3"));
        assert_eq!(form_value(&hit.body, "total_size").as_deref(), Some("10"));
        assert!(form_value(&hit.body, "parent_uuid").is_none());
        let expected_id = if index == 0 {
            None
        } else {
            Some("up-1".to_string())
        };
        assert_eq!(form_value(&hit.body, "upload_id"), expected_id);
    }
    let first_chunk = format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(b"0123"));
    assert_eq!(form_value(&hits[0].body, "chunk_hash"), Some(first_chunk));
    let lower = hits[0].body.to_ascii_lowercase();
    assert!(lower.contains("content-type: application/octet-stream"));
    assert_eq!(
        super::transfer::part_media_type("报告.PDF"),
        "application/pdf"
    );
}

#[tokio::test]
async fn storage_rejection_carries_status_and_envelope_code() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("dup.txt");
    std::fs::write(&file, b"x").unwrap();
    let (session, _mock) = start(vec![(409, json!({"code": 40901, "message": "exists"}))]).await;

    let err = upload_file(&session, &file, None, UPLOAD_CHUNK_BYTES)
        .await
        .expect_err("rejected");
    assert_eq!(err.code, codes::CLOUD_DRIVE_UPLOAD_REJECTED);
    assert_eq!(err.storage_status, Some(409));
    assert_eq!(err.storage_code, Some(40901));
    assert!(!err.message.contains(TEST_TOKEN));
}

#[tokio::test]
async fn replace_patches_object_and_rejects_bad_uuid() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("plan.docx");
    std::fs::write(&file, b"new content").unwrap();
    let object = json!({"uuid": "obj-3", "size_bytes": 11});
    let (session, mock) = start(vec![ok(object.clone())]).await;

    let result = replace_file(&session, &file, "obj-3").await.unwrap();
    assert_eq!(result.object, Some(object));
    let hits = mock.hits.lock().unwrap().clone();
    assert_eq!(
        (hits[0].method.as_str(), hits[0].path.as_str()),
        ("PATCH", "/api/v1/storage/obj-3")
    );
    assert!(hits[0].body.contains("new content"));
    assert!(hits[0].body.contains("wordprocessingml.document"));

    let err = replace_file(&session, &file, "../upload")
        .await
        .expect_err("bad uuid");
    assert_eq!(err.code, codes::CLOUD_DRIVE_UPLOAD_FAILED);
    assert_eq!(mock.hits.lock().unwrap().len(), 1);
}
