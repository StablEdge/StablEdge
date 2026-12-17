use super::super::codes::{ACK_BAD_REQUEST, ACK_DESKTOP_UNAVAILABLE, ACK_TOO_LARGE};
use super::super::constants::{DEFAULT_MIME, KB_MAX_DOWNLOAD_BYTES};
use super::mock::{MockStorage, Route};
use super::{client, tokens};
use serde_json::{json, Value};

const UUID: &str = "0123456789abcdef0123456789abcdef";
const DETAIL: &str = "/api/v1/storage/0123456789abcdef0123456789abcdef";
const CONTENT: &str = "/api/v1/storage";
const SECRET: &str = "download-secret-token";

fn route(value: Value) -> Route {
    serde_json::from_value(value).unwrap()
}

fn detail(data: Value) -> Route {
    route(json!({
        "method": "GET", "path": DETAIL, "status": 200,
        "json": {"code": 0, "message": "ok", "data": data}
    }))
}

fn content(text: String) -> Route {
    route(json!({
        "method": "GET", "path": CONTENT, "status": 200,
        "query_has": {"object_uuid": UUID, "disposition": "attachment"},
        "text": text
    }))
}

#[tokio::test]
async fn downloads_name_mime_and_bytes_with_the_bearer_token() {
    let mock = MockStorage::start(vec![
        detail(json!({
            "uuid": UUID, "name": "说明.txt", "object_kind": "file",
            "is_dir": false, "size_bytes": 5, "mime_type": "text/plain"
        })),
        content("hello".to_string()),
    ])
    .await;
    let kb = client(&mock.base, true, &tokens(&[SECRET]));
    let blob = kb.kb_fetch_content(UUID).await.unwrap();
    assert_eq!(blob.name, "说明.txt");
    assert_eq!(blob.mime, "text/plain");
    assert_eq!(blob.bytes, b"hello");
    let debug = format!("{blob:?}");
    assert!(!debug.contains("hello"), "{debug}");
    let hits = mock.hits();
    assert_eq!(hits.len(), 2);
    let bearer = format!("Bearer {SECRET}");
    assert!(hits
        .iter()
        .all(|hit| hit.header("authorization") == Some(bearer.as_str())));
}

#[tokio::test]
async fn native_docs_download_with_the_default_mime() {
    let mock = MockStorage::start(vec![
        detail(json!({"uuid": UUID, "name": "周报", "object_kind": "doc", "size_bytes": 3})),
        content("# a".to_string()),
    ])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    let blob = kb.kb_fetch_content(UUID).await.unwrap();
    assert_eq!(blob.mime, DEFAULT_MIME);
    assert_eq!(blob.bytes, b"# a");
}

#[tokio::test]
async fn folders_are_rejected_before_fetching_content() {
    let mock = MockStorage::start(vec![detail(
        json!({"uuid": UUID, "name": "资料", "object_kind": "folder", "is_dir": true}),
    )])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    let error = kb.kb_fetch_content(UUID).await.unwrap_err();
    assert_eq!(error.code, ACK_BAD_REQUEST);
    assert_eq!(
        error.message.as_deref(),
        Some("folders cannot be downloaded")
    );
    assert_eq!(mock.hits().len(), 1);
}

#[tokio::test]
async fn declared_size_over_the_limit_is_too_large() {
    let mock = MockStorage::start(vec![detail(json!({
        "uuid": UUID, "name": "big.zip", "object_kind": "file",
        "size_bytes": KB_MAX_DOWNLOAD_BYTES + 1
    }))])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    let error = kb.kb_fetch_content(UUID).await.unwrap_err();
    assert_eq!(error.code, ACK_TOO_LARGE);
    assert_eq!(error.message.as_deref(), Some("file is larger than 20 MB"));
    assert_eq!(mock.hits().len(), 1);
}

#[tokio::test]
async fn content_over_the_limit_is_too_large_even_if_metadata_lied() {
    let over = usize::try_from(KB_MAX_DOWNLOAD_BYTES).unwrap() + 1;
    let mock = MockStorage::start(vec![
        detail(json!({"uuid": UUID, "name": "a.bin", "object_kind": "file", "size_bytes": 1})),
        content("a".repeat(over)),
    ])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    let error = kb.kb_fetch_content(UUID).await.unwrap_err();
    assert_eq!(error.code, ACK_TOO_LARGE);
}

#[tokio::test]
async fn content_failure_is_unreachable_without_leaking_the_token() {
    let mock = MockStorage::start(vec![
        detail(json!({"uuid": UUID, "name": "a.bin", "object_kind": "file", "size_bytes": 1})),
        route(json!({
            "method": "GET", "path": CONTENT, "status": 500,
            "json": {"code": 500, "message": "boom", "data": null}
        })),
    ])
    .await;
    let kb = client(&mock.base, true, &tokens(&[SECRET]));
    let error = kb.kb_fetch_content(UUID).await.unwrap_err();
    assert_eq!(error.code, ACK_DESKTOP_UNAVAILABLE);
    assert!(!format!("{error:?}").contains(SECRET));
}

#[tokio::test]
async fn signed_out_and_bad_uuid_send_nothing() {
    let mock = MockStorage::start(Vec::new()).await;
    let signed_out = client(&mock.base, false, &tokens(&["t1"]));
    let error = signed_out.kb_fetch_content(UUID).await.unwrap_err();
    assert_eq!(error.code, ACK_DESKTOP_UNAVAILABLE);
    let kb = client(&mock.base, true, &tokens(&["t1"]));
    let error = kb.kb_fetch_content("bad").await.unwrap_err();
    assert_eq!(error.code, ACK_BAD_REQUEST);
    let error = signed_out.kb_fetch_content("").await.unwrap_err();
    assert_eq!(error.code, ACK_BAD_REQUEST);
    assert_eq!(error.message.as_deref(), Some("object_uuid is required"));
    assert!(mock.hits().is_empty());
}
