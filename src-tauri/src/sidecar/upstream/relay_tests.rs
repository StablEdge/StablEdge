//! 中继端到端：sidecar 端（连接代码扮演）经真管道调 `net.upstream`，宿主中继发往本机 axum 服务。
//! 域名一律用假解析器指到要测的地址，顺带验证钉住。

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::any;
use axum::Router;
use futures_util::future::BoxFuture;
use futures_util::stream::{self, StreamExt};
use reqwest::header::HeaderName;
use serde_json::{json, Value};

use super::*;
use crate::ipc::sidecar_pipe::fields::ORIGIN;
use crate::sidecar::pipe::calls::{self, CallSpec, ChannelBlob, StreamItem};
use crate::sidecar::pipe::test_support::{pair, WAIT};
use crate::sidecar::upstream::authority::{SecretHeader, UpstreamAuth, UpstreamGrant};

const KEY: &str = "sk-test-0123456789";
const FILL_HEADER: &str = "x-api-key";
const DOMAIN: &str = "upstream.test";
const SLOW_BODY_DELAY: Duration = Duration::from_secs(10);
const SHORT_READ_TIMEOUT_MS: u64 = 200;

/// 已确认的本机服务：放行 TrustedLocal，带 `auth` 时代填 `x-api-key`。
struct LocalKey;

impl UpstreamAuthority for LocalKey {
    fn authorize<'a>(
        &'a self,
        _target: &'a UpstreamTarget,
        auth: Option<&'a UpstreamAuth>,
    ) -> BoxFuture<'a, Result<UpstreamGrant, UpstreamDenied>> {
        Box::pin(async move {
            let fill = auth.map(|_| HeaderFill {
                name: HeaderName::from_static(FILL_HEADER),
                value: SecretHeader::new(KEY.to_owned()),
                redact: Vec::new(),
            });
            Ok(UpstreamGrant {
                fill,
                scope: UpstreamScope::TrustedLocal,
            })
        })
    }
}

fn lookup_to(ip: IpAddr) -> HostLookup {
    Arc::new(move |_domain: String, port: u16| -> BoxFuture<'static, _> {
        Box::pin(async move { Ok(vec![SocketAddr::new(ip, port)]) })
    })
}

const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

fn local_key() -> Relay {
    Relay::fixed(Some(Arc::new(LocalKey)), lookup_to(LOOPBACK))
}

async fn echo(headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let get = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    };
    let seen = get(FILL_HEADER);
    let text = format!(
        "key={seen};ae={};host={};len={}",
        get(header::ACCEPT_ENCODING.as_str()),
        get(header::HOST.as_str()),
        body.len()
    );
    ([("x-seen-key", seen)], text)
}

async fn redirect() -> impl IntoResponse {
    (StatusCode::FOUND, [(header::LOCATION, "/echo")])
}

async fn slow() -> impl IntoResponse {
    let first = stream::once(async { Ok::<_, std::io::Error>(Bytes::from_static(b"a")) });
    let late = stream::once(async {
        tokio::time::sleep(SLOW_BODY_DELAY).await;
        Ok(Bytes::from_static(b"b"))
    });
    Body::from_stream(first.chain(late))
}

async fn server() -> u16 {
    let listener = tokio::net::TcpListener::bind((LOOPBACK, 0))
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let app = Router::new()
        .route("/echo", any(echo))
        .route("/redirect", any(redirect))
        .route("/slow", any(slow));
    tokio::spawn(async move { axum::serve(listener, app).await });
    port
}

#[derive(Default)]
struct Outcome {
    head: Option<Value>,
    body: Vec<u8>,
    err: Option<PipeErr>,
}

impl Outcome {
    fn status(&self) -> u64 {
        self.head.as_ref().expect("head")[f::STATUS]
            .as_u64()
            .expect("status")
    }

    fn header(&self, name: &str) -> Option<String> {
        let headers = self.head.as_ref().expect("head")[f::HEADERS]
            .as_array()
            .expect("headers")
            .clone();
        headers
            .iter()
            .find(|pair| pair[0] == name)
            .map(|pair| pair[1].as_str().expect("value").to_owned())
    }

    fn code(&self) -> &str {
        &self.err.as_ref().expect("an error").code
    }
}

async fn call(relay: Relay, params: Value, blob: Option<&[u8]>) -> Outcome {
    let mut host = PipeHandlers::default();
    register_with(&mut host, relay);
    let (_host, sidecar) = pair(host, PipeHandlers::default());
    let spec = CallSpec {
        method: methods::NET_UPSTREAM,
        params,
        meta: None,
        deadline: None,
        blob: blob.map(|b| ChannelBlob::Bytes(b.to_vec())),
    };
    let mut outgoing = calls::start(&sidecar.shared, spec).await.expect("req sent");
    let mut outcome = Outcome::default();
    while let Some(item) = tokio::time::timeout(WAIT, outgoing.next(None))
        .await
        .expect("relay answered")
    {
        match item {
            Ok(StreamItem::Chunk(head)) => outcome.head = Some(head),
            Ok(StreamItem::Binary(bytes)) => outcome.body.extend(bytes),
            Ok(StreamItem::Done(value)) => panic!("unexpected unary result {value}"),
            Err(err) => outcome.err = Some(err),
        }
    }
    outcome
}

fn params(method: &str, url: &str) -> Value {
    json!({ f::METHOD: method, f::URL: url })
}

fn with_auth(mut params: Value) -> Value {
    params[f::AUTH] = json!({ f::KEY_REF: "key-1", f::AUTH_STYLE: "header-x-api-key" });
    params
}

#[tokio::test]
async fn fills_the_key_replaces_the_placeholder_and_masks_the_echo() {
    let port = server().await;
    let mut request = with_auth(params("POST", &format!("http://{DOMAIN}:{port}/echo")));
    request[f::HEADERS] = json!([
        [FILL_HEADER, "placeholder"],
        ["Accept-Encoding", "gzip"],
        ["Host", "evil.example"],
        ["Content-Type", "application/json"]
    ]);
    let outcome = call(local_key(), request, Some(b"hello")).await;
    assert!(outcome.err.is_none(), "{:?}", outcome.err);
    assert_eq!(outcome.status(), 200);
    let body = String::from_utf8(outcome.body.clone()).expect("utf8");
    assert_eq!(
        body,
        format!("key=***;ae=identity;host={DOMAIN}:{port};len=5")
    );
    assert_eq!(outcome.header("x-seen-key").as_deref(), Some("***"));
    assert_eq!(outcome.header("content-length"), None);
}

#[tokio::test]
async fn redirects_come_back_instead_of_being_followed() {
    let port = server().await;
    let outcome = call(
        local_key(),
        params("GET", &format!("http://{DOMAIN}:{port}/redirect")),
        None,
    )
    .await;
    assert_eq!(outcome.status(), 302);
    assert_eq!(outcome.header("location").as_deref(), Some("/echo"));
    assert!(outcome.err.is_none());
}

#[tokio::test]
async fn team_default_refuses_auth_http_and_private_targets() {
    let port = server().await;
    let team = || Relay::fixed(None, lookup_to(IpAddr::V4(Ipv4Addr::new(10, 1, 2, 3))));
    let https_local = format!("https://127.0.0.1:{port}/echo");
    let cases = [
        (
            with_auth(params("GET", &https_local)),
            codes::UPSTREAM_AUTH_UNAVAILABLE,
        ),
        (
            params("GET", &format!("http://127.0.0.1:{port}/echo")),
            codes::UPSTREAM_SCHEME_NOT_ALLOWED,
        ),
        (params("GET", &https_local), codes::UPSTREAM_PRIVATE_ADDRESS),
        (
            params("GET", &format!("https://{DOMAIN}/x")),
            codes::UPSTREAM_PRIVATE_ADDRESS,
        ),
    ];
    for (request, code) in cases {
        let outcome = call(team(), request, None).await;
        assert_eq!(outcome.code(), code);
        assert!(outcome.head.is_none());
    }
    let outcome = call(team(), params("GET", &https_local), None).await;
    let detail = outcome.err.expect("denied").detail.expect("detail");
    assert_eq!(detail[ORIGIN], format!("https://127.0.0.1:{port}"));
}

#[tokio::test]
async fn trusted_local_refuses_public_addresses() {
    let relay = Relay::fixed(
        Some(Arc::new(LocalKey)),
        lookup_to(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))),
    );
    let outcome = call(relay, params("GET", &format!("http://{DOMAIN}/x")), None).await;
    assert_eq!(outcome.code(), codes::UPSTREAM_PUBLIC_ADDRESS);
}

#[tokio::test]
async fn malformed_params_are_rejected_before_any_network() {
    let url = format!("http://{DOMAIN}/x");
    let mut bad_headers = params("GET", &url);
    bad_headers[f::HEADERS] = json!({"a": "b"});
    let mut zero_timeout = params("GET", &url);
    zero_timeout[f::READ_TIMEOUT_MS] = json!(0);
    let cases = [
        (params("TRACE", &url), codes::UPSTREAM_REQUEST_INVALID),
        (bad_headers, codes::UPSTREAM_REQUEST_INVALID),
        (zero_timeout, codes::UPSTREAM_REQUEST_INVALID),
        (
            params("GET", "ftp://upstream.test/x"),
            codes::UPSTREAM_URL_INVALID,
        ),
        (
            params("GET", "http://user:pw@upstream.test/x"),
            codes::UPSTREAM_URL_INVALID,
        ),
    ];
    for (request, code) in cases {
        assert_eq!(call(local_key(), request, None).await.code(), code);
    }
}

#[tokio::test]
async fn an_idle_body_times_out_after_the_head() {
    let port = server().await;
    let mut request = params("GET", &format!("http://{DOMAIN}:{port}/slow"));
    request[f::READ_TIMEOUT_MS] = json!(SHORT_READ_TIMEOUT_MS);
    let outcome = call(local_key(), request, None).await;
    assert_eq!(outcome.status(), 200);
    assert_eq!(outcome.body, b"a");
    assert_eq!(outcome.code(), codes::TIMEOUT);
}
