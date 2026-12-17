//! `SidecarHttp`：代际选择、宿主内部标记、路径编码、状态码与 reqwest 写法对齐。

use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};

use super::*;
use crate::sidecar::pipe::fake_http::{self, FakeResponse};
use crate::sidecar::pipe::http::encode_path;

const WAIT: Duration = Duration::from_secs(5);
const GENERATION: u64 = 7;
const NOT_FOUND: u16 = 404;

fn echo() -> fake_http::FakeSidecar {
    fake_http::serve(GENERATION, |request| match request.path.as_str() {
        "/missing" => FakeResponse::status(NOT_FOUND),
        _ => FakeResponse::ok_json(&json!({
            "path": request.path,
            "query": request.query,
            "internal": request.internal,
            "body": request.json(),
        })),
    })
}

#[tokio::test]
async fn sends_to_the_current_generation_with_json_body() {
    let _sidecar = echo();
    assert_eq!(current_generation(), Some(GENERATION));
    let body: Value = SidecarHttp::with_timeout(WAIT)
        .post("/api/v1/x?a=1")
        .json(&json!({"k": "v"}))
        .send()
        .await
        .expect("send")
        .error_for_status()
        .expect("2xx")
        .json()
        .await
        .expect("json");
    assert_eq!(body["path"], "/api/v1/x");
    assert_eq!(body["query"], "a=1");
    assert_eq!(body["internal"], false);
    assert_eq!(body["body"], json!({"k": "v"}));
}

#[tokio::test]
async fn host_internal_is_flagged_on_the_wire() {
    let sidecar = echo();
    SidecarHttp::with_timeout(WAIT)
        .host_internal()
        .post("/api/v1/agent/cancel")
        .send()
        .await
        .expect("send");
    let seen = sidecar.requests_to("/api/v1/agent/cancel");
    assert_eq!(seen.len(), 1);
    assert!(seen[0].internal);
}

#[tokio::test]
async fn pinned_to_a_replaced_generation_is_peer_gone_without_sending() {
    let sidecar = echo();
    let err = SidecarHttp::with_timeout(WAIT)
        .pinned(GENERATION + 1)
        .get("/api/v1/x")
        .send()
        .await
        .err()
        .expect("stale generation");
    assert_eq!(err.code(), crate::ipc::sidecar_pipe_codes::PEER_GONE);
    assert!(sidecar.requests().is_empty());
}

#[tokio::test]
async fn no_sidecar_is_peer_gone() {
    let err = SidecarHttp::with_timeout(WAIT)
        .get("/health")
        .send()
        .await
        .err()
        .expect("nothing running");
    assert_eq!(err.code(), crate::ipc::sidecar_pipe_codes::PEER_GONE);
    assert!(!err.is_timeout());
}

#[tokio::test]
async fn non_success_status_maps_like_reqwest() {
    let _sidecar = echo();
    let response = SidecarHttp::with_timeout(WAIT)
        .get("/missing")
        .send()
        .await
        .expect("send");
    assert_eq!(response.status().as_u16(), NOT_FOUND);
    let err = response.error_for_status().err().expect("404");
    assert_eq!(err.status().map(|s| s.as_u16()), Some(NOT_FOUND));
}

#[tokio::test]
async fn body_stream_yields_the_whole_body() {
    let _sidecar = echo();
    let response = SidecarHttp::new(None)
        .get("/stream")
        .send()
        .await
        .expect("send");
    let chunks: Vec<Vec<u8>> = response
        .bytes_stream()
        .map(|item| item.expect("chunk"))
        .collect()
        .await;
    let all: Vec<u8> = chunks.concat();
    let body: Value = serde_json::from_slice(&all).expect("json");
    assert_eq!(body["path"], "/stream");
}

#[test]
fn paths_are_percent_encoded_and_normalized() {
    let (path, query) = encode_path("/api/v1/threads/a b/中/../x?q=中 文").expect("path");
    assert_eq!(path, "/api/v1/threads/a%20b/x");
    assert_eq!(query, "q=%E4%B8%AD%20%E6%96%87");
    assert!(encode_path("api/no-slash").is_err());
}
