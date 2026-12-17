//! HTTP over pipe 客户端：用连接代码扮演 sidecar 的 `http` 方法（回包形状同 Python `asgi.py`）。

use std::time::Duration;

use futures_util::StreamExt;
use reqwest::Method;
use serde_json::{json, Value};

use super::handlers::{HostCall, PipeHandlers, Reply};
use super::http::HttpRequest;
use super::test_support::{pair, rpc, WAIT};
use super::wire::PipeErr;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_http::{fields, methods};

const SSE_PARTS: usize = 3;
const SHORT: Duration = Duration::from_millis(100);
const CREATED: u16 = 201;
const NOT_FOUND: u16 = 404;
const OK: u16 = 200;

async fn head(call: &HostCall, status: u16, headers: Value) -> Result<(), PipeErr> {
    call.out
        .chunk(json!({fields::STATUS: status, fields::HEADERS: headers}))
        .await
}

async fn fake_http(mut call: HostCall) -> Result<Reply, PipeErr> {
    let path = call.params[fields::PATH]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    match path.as_str() {
        "/echo" => {
            let mut body = Vec::new();
            if let Some(mut blob) = call.blob.take() {
                while let Some(bytes) = blob.next().await {
                    body.extend(bytes);
                }
            }
            head(&call, CREATED, json!([["X-Echo", "yes"]])).await?;
            let echoed = json!({"params": call.params, "body": String::from_utf8_lossy(&body)});
            call.out.binary(echoed.to_string().as_bytes()).await?;
        }
        "/sse" => {
            head(&call, OK, json!([["content-type", "text/event-stream"]])).await?;
            for i in 0..SSE_PARTS {
                call.out.binary(format!("data: {i}\n\n").as_bytes()).await?;
            }
        }
        "/hang" => {
            head(&call, OK, json!([])).await?;
            std::future::pending::<()>().await;
        }
        "/headless" => return Ok(Reply::Value(json!({"oops": true}))),
        _ => head(&call, NOT_FOUND, json!([])).await?,
    }
    Ok(Reply::Streamed)
}

fn sidecar() -> PipeHandlers {
    let mut handlers = PipeHandlers::default();
    handlers.register(methods::HTTP, fake_http);
    handlers
}

#[tokio::test]
async fn json_request_round_trip_with_query_headers_and_body() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar());
    let request = HttpRequest::new(Method::POST, "/echo?a=1&b=2", Some(WAIT))
        .header("x-trace", "t1")
        .json(&json!({"k": "你好"}))
        .expect("json body");
    let response = rpc(&host).http(request).await.expect("http");
    assert_eq!(response.status(), CREATED);
    assert!(response.is_success());
    assert_eq!(response.header("x-echo"), Some("yes"));
    let body: Value = response.json().await.expect("json");
    let params = &body["params"];
    assert_eq!(params[fields::METHOD], "POST");
    assert_eq!(params[fields::PATH], "/echo");
    assert_eq!(params[fields::QUERY], "a=1&b=2");
    assert_eq!(
        params[fields::HEADERS],
        json!([["x-trace", "t1"], ["content-type", "application/json"]])
    );
    assert_eq!(body["body"], r#"{"k":"你好"}"#);
}

#[tokio::test]
async fn status_errors_are_responses_not_pipe_errors() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar());
    let request = HttpRequest::new(Method::GET, "/missing", Some(WAIT));
    let response = rpc(&host).http(request).await.expect("http");
    assert_eq!(response.status(), NOT_FOUND);
    assert!(!response.is_success());
    assert!(response.bytes().await.expect("body").is_empty());
}

#[tokio::test]
async fn sse_body_streams_part_by_part() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar());
    let request = HttpRequest::new(Method::GET, "/sse", None);
    let response = rpc(&host).http(request).await.expect("http");
    let parts: Vec<Vec<u8>> = response
        .into_stream()
        .map(|item| item.expect("part"))
        .collect()
        .await;
    let expected: Vec<Vec<u8>> = (0..SSE_PARTS)
        .map(|i| format!("data: {i}\n\n").into_bytes())
        .collect();
    assert_eq!(parts, expected);
}

#[tokio::test]
async fn timeout_covers_reading_the_body() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar());
    let request = HttpRequest::new(Method::GET, "/hang", Some(SHORT));
    let response = rpc(&host).http(request).await.expect("head arrives");
    let err = response.bytes().await.expect_err("body never ends");
    assert_eq!(err.code, codes::TIMEOUT);
}

#[tokio::test]
async fn answer_without_head_is_a_protocol_error() {
    let (host, _sidecar) = pair(PipeHandlers::default(), sidecar());
    let request = HttpRequest::new(Method::GET, "/headless", Some(WAIT));
    let Err(err) = rpc(&host).http(request).await else {
        panic!("expected a protocol error");
    };
    assert_eq!(err.code, codes::PROTOCOL_ERROR);
}
