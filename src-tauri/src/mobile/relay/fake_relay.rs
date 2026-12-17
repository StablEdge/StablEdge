//! 单测用的本机假中转：127.0.0.1 明文 WS，校验签名头，不联网。
use std::sync::{Arc, Mutex};

use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::handshake::server::{
    Callback, ErrorResponse, Request, Response,
};
use tokio_tungstenite::tungstenite::http::{HeaderMap, HeaderValue, StatusCode, Uri};
use tokio_tungstenite::WebSocketStream;

use super::constants::{HEADER_NONCE, HEADER_SERVER_TIME, HEADER_SIGNATURE, HEADER_TS};
use super::dial::Signer;
use super::noise::Key32;
use super::sign::{b64u, ws_signature};

pub const TEST_RV_ID: &str = "r_testrv";
pub const TEST_RV_KEY: Key32 = [5u8; 32];

pub type ServerWs = WebSocketStream<TcpStream>;
type Captured = Arc<Mutex<Option<(Uri, HeaderMap)>>>;

pub async fn bind() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    (listener, format!("http://127.0.0.1:{port}"))
}

pub fn signer(base: &str) -> Signer {
    Signer::new(base, TEST_RV_ID, &b64u(&TEST_RV_KEY)).expect("signer")
}

fn header(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned()
}

/// 接一条升级并按 §1.2 验签；返回服务端 WS 与客户端实际带的 ts（毫秒）。
pub async fn accept_signed(listener: &TcpListener, expected_path: &str) -> (ServerWs, i64) {
    let (tcp, _) = listener.accept().await.expect("accept");
    let slot: Captured = Arc::default();
    let ws = tokio_tungstenite::accept_hdr_async(tcp, CaptureRequest(slot.clone()))
        .await
        .expect("upgrade");
    let (uri, headers) = slot.lock().expect("lock").take().expect("captured");
    assert_eq!(uri.path(), expected_path);
    let pairs: Vec<(String, String)> = uri
        .query()
        .unwrap_or_default()
        .split('&')
        .filter_map(|kv| kv.split_once('='))
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect();
    let params: Vec<(&str, &str)> = pairs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let ts = header(&headers, HEADER_TS);
    let expected = ws_signature(
        &TEST_RV_KEY,
        expected_path,
        &params,
        &ts,
        &header(&headers, HEADER_NONCE),
    );
    assert_eq!(header(&headers, HEADER_SIGNATURE), expected, "signature");
    (ws, ts.parse().expect("ts"))
}

/// 以 401 + `X-Relay-Server-Time` 拒绝一次升级。
pub async fn reject_unauthorized(listener: &TcpListener, server_time: i64) {
    reject_upgrade(listener, StatusCode::UNAUTHORIZED, Some(server_time)).await;
}

/// 以指定状态码拒绝一次升级（如 410 rv_gone）。
pub async fn reject_upgrade(listener: &TcpListener, status: StatusCode, server_time: Option<i64>) {
    let (tcp, _) = listener.accept().await.expect("accept");
    let callback = RejectUpgrade {
        status,
        server_time,
    };
    let _ = tokio_tungstenite::accept_hdr_async(tcp, callback).await;
}

// 下面两个回调用 trait impl 而不是闭包：返回类型由 tungstenite Callback 规定，
// 不能为 clippy::result_large_err 装箱（同 handshake.rs 的 PathCheck）。

/// 放行升级，并把请求的 URI 与头存进槽位供验签。
struct CaptureRequest(Captured);

impl Callback for CaptureRequest {
    fn on_request(self, request: &Request, response: Response) -> Result<Response, ErrorResponse> {
        *self.0.lock().expect("lock") = Some((request.uri().clone(), request.headers().clone()));
        Ok(response)
    }
}

/// 以指定状态码（可选带 `X-Relay-Server-Time`）拒绝升级。
struct RejectUpgrade {
    status: StatusCode,
    server_time: Option<i64>,
}

impl Callback for RejectUpgrade {
    fn on_request(self, _: &Request, _: Response) -> Result<Response, ErrorResponse> {
        let mut error = ErrorResponse::new(None);
        *error.status_mut() = self.status;
        if let Some(server_time) = self.server_time {
            error.headers_mut().insert(
                HEADER_SERVER_TIME,
                HeaderValue::from_str(&server_time.to_string()).expect("value"),
            );
        }
        Err(error)
    }
}

/// 一条普通 HTTP 请求（注册 / 作废）：请求行 + 小写头名 + 原始体字节。
pub struct HttpRequest {
    pub line: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    stream: TcpStream,
}

impl HttpRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }

    /// 回一个 JSON 响应并关连接（`Connection: close`，客户端不会复用到下一条脚本）。
    pub async fn respond(mut self, status: u16, extra: &[(&str, String)], body: &str) {
        use tokio::io::AsyncWriteExt;
        let mut head = format!(
            "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n",
            body.len()
        );
        for (name, value) in extra {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        let _ = self.stream.write_all(head.as_bytes()).await;
        let _ = self.stream.write_all(body.as_bytes()).await;
        let _ = self.stream.shutdown().await;
    }
}

pub async fn accept_http(listener: &TcpListener) -> HttpRequest {
    use tokio::io::AsyncReadExt;
    let (mut stream, _) = listener.accept().await.expect("accept");
    let mut raw = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let read = stream.read(&mut chunk).await.expect("read");
        assert!(read > 0, "client closed before headers");
        raw.extend_from_slice(&chunk[..read]);
        if let Some(at) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break at;
        }
    };
    let head = String::from_utf8_lossy(&raw[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let line = lines.next().unwrap_or_default().to_owned();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned()))
        .collect();
    let length: usize = headers
        .iter()
        .find(|(k, _)| k == "content-length")
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    let mut body = raw[head_end + 4..].to_vec();
    while body.len() < length {
        let read = stream.read(&mut chunk).await.expect("read body");
        assert!(read > 0, "client closed mid-body");
        body.extend_from_slice(&chunk[..read]);
    }
    HttpRequest {
        line,
        headers,
        body,
        stream,
    }
}
