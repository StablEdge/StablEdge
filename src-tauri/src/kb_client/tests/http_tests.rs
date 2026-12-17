use super::super::codes::{ACK_DESKTOP_UNAVAILABLE, KB_LIST};
use super::super::credentials::StorageCredential;
use super::super::error::{KbError, KbErrorKind};
use super::mock::{MockStorage, Route};
use super::{client, tokens, CONTEXT_ID, DEVICE_ID};
use serde_json::{json, Value};

const SECRET: &str = "secret-token-value";
const OBJECTS: &str = "/api/v1/storage/objects";

fn route(value: Value) -> Route {
    serde_json::from_value(value).unwrap()
}

fn ok_page() -> Value {
    json!({"code": 0, "message": "ok", "data": {"items": [], "total": 0}})
}

#[tokio::test]
async fn sends_the_storage_headers() {
    let mock = MockStorage::start(vec![route(
        json!({"method": "GET", "path": OBJECTS, "status": 200, "json": ok_page()}),
    )])
    .await;
    let kb = client(&format!("{}/", mock.base), true, &tokens(&[SECRET]));
    let body = json!({"parent_uuid": "p"});
    kb.kb_read(KB_LIST, &body).await.unwrap();
    let hits = mock.hits();
    assert_eq!(hits.len(), 1);
    let hit = &hits[0];
    let bearer = format!("Bearer {SECRET}");
    assert_eq!(hit.header("authorization"), Some(bearer.as_str()));
    assert_eq!(hit.header("x-client-platform"), Some("stabledge-desktop"));
    assert_eq!(hit.header("x-device-id"), Some(DEVICE_ID));
    assert_eq!(hit.header("content-type"), Some("application/json"));
    assert!(hit.header("x-request-id").is_some_and(|id| !id.is_empty()));
    assert_eq!(hit.query, "parent_uuid=p&page=1&page_size=50");
}

#[tokio::test]
async fn renews_once_after_401_and_resends_with_the_new_token() {
    let mock = MockStorage::start(vec![
        route(json!({
            "method": "GET", "path": OBJECTS, "status": 401,
            "header_has": {"authorization": "Bearer t1"},
            "json": {"code": 401, "message": "expired", "data": null}
        })),
        route(json!({
            "method": "GET", "path": OBJECTS, "status": 200,
            "header_has": {"authorization": "Bearer t2"}, "json": ok_page()
        })),
    ])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1", "t2", "t3"]));
    let body = json!({"parent_uuid": "p"});
    assert!(kb.kb_read(KB_LIST, &body).await.is_ok());
    assert_eq!(mock.hits().len(), 2);
}

#[tokio::test]
async fn stops_after_one_retry_when_the_retry_is_rejected_too() {
    let mock = MockStorage::start(vec![route(json!({
        "method": "GET", "path": OBJECTS, "status": 401,
        "json": {"code": 401, "message": "expired", "data": null}
    }))])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1", "t2", "t3"]));
    let body = json!({"parent_uuid": "p"});
    let error = kb.kb_read(KB_LIST, &body).await.unwrap_err();
    assert_eq!(error.code, ACK_DESKTOP_UNAVAILABLE);
    assert_eq!(mock.hits().len(), 2);
}

#[tokio::test]
async fn never_retries_a_password_changed_401() {
    let mock = MockStorage::start(vec![route(json!({
        "method": "GET", "path": OBJECTS, "status": 401,
        "json": {"code": 401, "message": "revoked", "data": {"error": "PASSWORD_CHANGED"}}
    }))])
    .await;
    let kb = client(&mock.base, true, &tokens(&["t1", "t2"]));
    let body = json!({"parent_uuid": "p"});
    let error = kb.kb_read(KB_LIST, &body).await.unwrap_err();
    assert_eq!(error.code, ACK_DESKTOP_UNAVAILABLE);
    assert_eq!(mock.hits().len(), 1);
}

#[tokio::test]
async fn unreachable_storage_maps_to_desktop_unavailable() {
    // 端口上没有服务：连接失败，没有任何响应。
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let kb = client(&base, true, &tokens(&["t1"]));
    let body = json!({"parent_uuid": "p"});
    let error = kb.kb_read(KB_LIST, &body).await.unwrap_err();
    assert_eq!(error.code, ACK_DESKTOP_UNAVAILABLE);
    assert_eq!(error.host_code, "KB_CLIENT_UNREACHABLE");
}

#[test]
fn token_never_appears_in_errors_or_debug_output() {
    let credential = StorageCredential::new(
        "https://x/",
        SECRET.to_string(),
        DEVICE_ID.to_string(),
        1,
        CONTEXT_ID.to_string(),
    );
    let debug = format!("{credential:?}");
    assert!(!debug.contains(SECRET));
    assert!(debug.contains("***"));
    assert_eq!(credential.base_url, "https://x");

    let errors = [
        KbError::classify(401, 401, "expired".to_string()),
        KbError::new(KbErrorKind::Internal, None),
        KbError::not_signed_in(),
        KbError::unreachable(),
    ];
    for error in errors {
        let ack = error.to_ack();
        for text in [format!("{error}"), format!("{error:?}"), format!("{ack:?}")] {
            assert!(!text.contains(SECRET), "{text}");
            assert!(!text.contains("Bearer"), "{text}");
        }
    }
}

#[test]
fn classify_follows_the_frontend_order() {
    let kind = |status, code| KbError::classify(status, code, String::new()).kind;
    assert_eq!(kind(409, 5502), KbErrorKind::Conflict);
    assert_eq!(kind(409, 409), KbErrorKind::Conflict);
    assert_eq!(kind(403, 5501), KbErrorKind::NotSignedIn);
    assert_eq!(kind(200, 4501), KbErrorKind::Forbidden);
    assert_eq!(kind(400, 4506), KbErrorKind::Forbidden);
    assert_eq!(kind(200, 404), KbErrorKind::NotFound);
    assert_eq!(kind(413, 1), KbErrorKind::TooLarge);
    assert_eq!(kind(422, 1), KbErrorKind::BadRequest);
    assert_eq!(kind(503, 1), KbErrorKind::Unreachable);
    assert_eq!(kind(400, 1), KbErrorKind::Internal);
}
