use super::*;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

/// 本文件的用例都连 127.0.0.1 上的桩服务，需要 `net.local` 已授权的策略。
fn local() -> NetTargetPolicy {
    NetTargetPolicy::from_local_grant(true)
}

fn fetched(bytes: &[u8], response_type: HostNetResponseType) -> HostNetFetchedResponse {
    HostNetFetchedResponse {
        status: 200,
        headers: BTreeMap::from([("content-type".to_owned(), "application/test".to_owned())]),
        bytes: bytes.to_vec(),
        response_type,
    }
}

type Captured = std::sync::Arc<tokio::sync::Mutex<Vec<u8>>>;

/// 127.0.0.1 上的单次桩服务：收完请求头后记下原始请求，再回 `200 ok`。
async fn header_capture_stub() -> (std::net::SocketAddr, Captured) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let received = Captured::default();
    let received_clone = received.clone();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        loop {
            let mut buf = [0u8; 1024];
            let n = socket.read(&mut buf).await.unwrap();
            request.extend_from_slice(&buf[..n]);
            if n == 0 || request.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        *received_clone.lock().await = request;
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
            .await
            .unwrap();
    });
    (address, received)
}

#[test]
fn response_type_defaults_to_text_for_compatibility() {
    let request: HostNetFetchRequest =
        serde_json::from_value(json!({ "url": "https://example.com" })).unwrap();
    assert_eq!(request.response_type, HostNetResponseType::Text);
}

#[test]
fn inline_modes_return_discriminated_payloads() {
    let text: serde_json::Value = serde_json::from_str(
        &fetched(b"hello", HostNetResponseType::Text)
            .serialize_inline()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(text["body_type"], "text");
    assert_eq!(text["body"], "hello");

    let json_body: serde_json::Value = serde_json::from_str(
        &fetched(br#"{"ok":true}"#, HostNetResponseType::Json)
            .serialize_inline()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(json_body["body_type"], "json");
    assert_eq!(json_body["body"]["ok"], true);

    let base64: serde_json::Value = serde_json::from_str(
        &fetched(&[0xff, 0x00], HostNetResponseType::Base64)
            .serialize_inline()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(base64["body_type"], "base64");
    assert_eq!(base64["body"], "/wA=");
}

#[test]
fn text_and_json_fail_with_stable_codes() {
    let text_error = fetched(&[0xff], HostNetResponseType::Text)
        .serialize_inline()
        .unwrap_err();
    assert_eq!(
        text_error.code,
        super::super::codes::PLUGIN_HOST_NET_RESPONSE_NOT_TEXT
    );

    let json_error = fetched(b"not-json", HostNetResponseType::Json)
        .serialize_inline()
        .unwrap_err();
    assert_eq!(
        json_error.code,
        super::super::codes::PLUGIN_HOST_NET_JSON_INVALID
    );
}

#[test]
fn blob_mode_serializes_the_standard_workspace_reference() {
    let blob = super::super::workspace::PluginWorkspaceBlobRef {
        blob_id: "0123456789abcdef0123456789abcdef".to_owned(),
        src: "__blob/0123456789abcdef0123456789abcdef".to_owned(),
        media_type: "image/png".to_owned(),
        size_bytes: 8,
        filename: None,
        created_at: 1,
    };
    let response: serde_json::Value = serde_json::from_str(
        &fetched(b"network", HostNetResponseType::Blob)
            .serialize_blob(blob)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(response["body_type"], "blob_ref");
    assert_eq!(
        response["blob"]["blob_id"],
        "0123456789abcdef0123456789abcdef"
    );
    assert_eq!(response["blob"]["media_type"], "image/png");
}

#[test]
fn blob_mode_serializes_worker_reference_without_a_browser_url() {
    let blob = super::super::workspace::PluginWorkerBlobRef {
        blob_id: "0123456789abcdef0123456789abcdef".to_owned(),
        media_type: "application/zip".to_owned(),
        size_bytes: 24 * 1024 * 1024,
        filename: Some("archive.zip".to_owned()),
        created_at: 1,
    };
    let response: serde_json::Value = serde_json::from_str(
        &fetched(b"network", HostNetResponseType::Blob)
            .serialize_worker_blob(blob)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(response["body_type"], "blob_ref");
    assert_eq!(response["blob"]["size_bytes"], 24 * 1024 * 1024);
    assert!(response["blob"].get("src").is_none());
}

#[tokio::test]
async fn streamed_body_stops_at_request_limit_without_content_length() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 1024];
        let _ = socket.read(&mut request).await;
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nabcd\r\n4\r\nefgh\r\n0\r\n\r\n",
            )
            .await
            .unwrap();
    });

    let params = json!({
        "url": format!("http://{address}/binary"),
        "max_bytes": 5,
        "response_type": "base64"
    })
    .to_string();
    let error = fetch(&params, local()).await.unwrap_err();
    assert_eq!(
        error.code,
        super::super::codes::PLUGIN_HOST_NET_RESPONSE_TOO_LARGE
    );
}

#[test]
fn base64_body_decodes_to_raw_bytes() {
    let decoded = super::decode_request_body(Some("aGVsbG8="), Some("base64")).unwrap();
    assert_eq!(decoded.as_deref(), Some(b"hello".as_slice()));
}

#[test]
fn invalid_base64_uses_stable_encoding_code() {
    let error = super::decode_request_body(Some("not-base64!!"), Some("base64")).unwrap_err();
    assert_eq!(
        error.code,
        super::super::codes::PLUGIN_HOST_NET_REQUEST_BODY_ENCODING_INVALID
    );
}

#[tokio::test]
async fn http_loopback_does_not_require_declared_domain_once_net_local_is_granted() {
    let (address, _) = header_capture_stub().await;
    let params = json!({
        "url": format!("http://{address}/health"),
        "method": "GET",
        "response_type": "text"
    })
    .to_string();
    let response = fetch(&params, local()).await.unwrap();
    assert_eq!(response.status, 200);
    assert_eq!(response.bytes(), b"ok");
}

#[tokio::test]
async fn custom_authorization_header_reaches_loopback_service() {
    let (address, received) = header_capture_stub().await;
    let params = json!({
        "url": format!("http://{address}/authorized"),
        "method": "GET",
        "headers": { "authorization": "Bearer plugin-secret" },
        "response_type": "text"
    })
    .to_string();
    fetch(&params, local()).await.unwrap();
    let request = String::from_utf8(received.lock().await.clone()).unwrap();
    assert!(request
        .to_ascii_lowercase()
        .contains("authorization: bearer plugin-secret"));
}

#[tokio::test]
async fn credential_injection_reaches_service_without_entering_request_json() {
    let (address, received) = header_capture_stub().await;
    let params = json!({
        "url": format!("http://{address}/authorized"),
        "method": "GET",
        "response_type": "text"
    })
    .to_string();
    assert!(!params.contains("plugin-secret"));
    fetch_with_credentials(
        &params,
        vec![
            HostNetCredentialInjection {
                location: crate::plugin::manifest::PluginCredentialLocation::Header,
                name: "authorization".to_owned(),
                prefix: "Bearer ".to_owned(),
                secret: "plugin-secret".to_owned(),
            },
            HostNetCredentialInjection {
                location: crate::plugin::manifest::PluginCredentialLocation::Query,
                name: "api_key".to_owned(),
                prefix: String::new(),
                secret: "query-secret".to_owned(),
            },
        ],
        local(),
    )
    .await
    .unwrap();
    let request = String::from_utf8(received.lock().await.clone()).unwrap();
    assert!(request.contains("GET /authorized?api_key=query-secret HTTP/1.1"));
    assert!(request
        .to_ascii_lowercase()
        .contains("authorization: bearer plugin-secret"));
}

#[tokio::test]
async fn credential_injected_url_is_not_exposed_by_transport_errors() {
    let params = json!({
        "url": "http://127.0.0.1:1/unreachable",
        "method": "GET",
        "timeout_ms": 100
    })
    .to_string();
    let error = fetch_with_credentials(
        &params,
        vec![HostNetCredentialInjection {
            location: crate::plugin::manifest::PluginCredentialLocation::Query,
            name: "token".to_owned(),
            prefix: String::new(),
            secret: "must-never-appear".to_owned(),
        }],
        local(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.message, "network request failed");
    assert!(!error.message.contains("must-never-appear"));
}

#[tokio::test]
async fn base64_body_is_sent_decoded_not_as_ascii_text() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let received = std::sync::Arc::new(tokio::sync::Mutex::new(Vec::<u8>::new()));
    let received_clone = received.clone();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        loop {
            let mut buf = [0u8; 2048];
            let n = socket.read(&mut buf).await.unwrap();
            if n == 0 {
                break;
            }
            request.extend_from_slice(&buf[..n]);
            if let Some(pos) = request.windows(4).position(|w| w == b"\r\n\r\n") {
                let header = &request[..pos];
                let content_length = header
                    .split(|&b| b == b'\n')
                    .find_map(|line| {
                        let line = std::str::from_utf8(line).ok()?.trim();
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|value| value.trim().parse::<usize>().ok())?
                    })
                    .unwrap_or(0);
                let start = pos + 4;
                while request.len() < start + content_length {
                    let n = socket.read(&mut buf).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    request.extend_from_slice(&buf[..n]);
                }
                *received_clone.lock().await = request[start..start + content_length].to_vec();
                break;
            }
        }
        socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
    });

    let params = json!({
        "url": format!("http://{address}/upload"),
        "method": "POST",
        "headers": { "content-type": "application/octet-stream" },
        "body": "AQIDBA==",
        "body_encoding": "base64",
        "response_type": "text"
    })
    .to_string();
    fetch(&params, local()).await.unwrap();
    assert_eq!(*received.lock().await, vec![1, 2, 3, 4]);
}

#[tokio::test]
async fn file_url_is_denied_without_checking_domains() {
    let params = json!({
        "url": "file:///etc/passwd",
        "method": "GET"
    })
    .to_string();
    let error = fetch(&params, NetTargetPolicy::default())
        .await
        .unwrap_err();
    assert_eq!(error.code, super::super::codes::PLUGIN_HOST_NET_DENIED);
}
