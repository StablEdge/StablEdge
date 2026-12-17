//! `events.connect` 私网拦截的真实连接用例：WebSocket / SSE 桩服务上验证授权、撤销与地址固定。
//! 共用夹具在 `target_tests.rs`。

use std::net::{IpAddr, Ipv4Addr};
use std::sync::atomic::Ordering;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::handshake::server::{
    Callback, ErrorResponse, Request, Response,
};

use super::tests::{assert_private_target, fixture, sequenced_lookup, service, set_net_local};
use crate::plugin::codes::PLUGIN_HOST_NET_PRIVATE_TARGET;
use crate::plugin::host_net::system_lookup;
use crate::plugin::manifest::PluginEventChannelKind;

/// 等待「不应出现的连接」的时长：期间监听端没收到连接即视为未建连。
const NO_CONNECTION_WAIT: Duration = Duration::from_millis(200);
const TEST_DEADLINE: Duration = Duration::from_secs(10);
const DOMAIN_HOST: &str = "events.test";

/// 握手回调：把客户端发来的 Host 头送回测试主体，然后照常放行握手。
/// 用具名类型实现 `Callback`，签名由 trait 固定，避免闭包返回大 `Err` 触发 `result_large_err`。
struct HostRecorder(tokio::sync::oneshot::Sender<String>);

impl Callback for HostRecorder {
    fn on_request(self, request: &Request, response: Response) -> Result<Response, ErrorResponse> {
        let host = request
            .headers()
            .get("host")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let _ = self.0.send(host);
        Ok(response)
    }
}

/// WebSocket 真实路径：授权后连到固定地址，Host 头保持原域名；撤销授权后重连被拒且不建连。
#[tokio::test]
async fn websocket_reconnect_rechecks_the_grant_and_pins_the_resolved_address() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let url = format!("ws://{DOMAIN_HOST}:{port}/socket");
    let (root, spec) = fixture(&url, PluginEventChannelKind::Websocket);
    // 三次建连：未授权被拒、授权后连上、撤销后重连被拒；每次都重新解析。
    const ATTEMPTS: usize = 3;
    let (lookup, calls) = sequenced_lookup(vec![IpAddr::V4(Ipv4Addr::LOCALHOST); ATTEMPTS]);
    let events = service(&root, lookup);
    let (_cancel, mut receiver) = watch::channel(false);
    let mut failures = 0;

    let (host_tx, host_rx) = tokio::sync::oneshot::channel::<String>();
    let server = tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let handshake = tokio_tungstenite::accept_hdr_async(socket, HostRecorder(host_tx)).await;
        assert!(handshake.is_ok(), "stub handshake");
        // 握手完成后立即丢弃连接，让客户端以「流已关闭」结束。
        listener
    });

    assert_private_target(
        events
            .run_websocket(&spec, &mut receiver, &mut failures)
            .await,
        "loopback without net.local",
    );
    set_net_local(&spec, true);
    let first = tokio::time::timeout(
        TEST_DEADLINE,
        events.run_websocket(&spec, &mut receiver, &mut failures),
    )
    .await
    .expect("granted connection finishes once the stub closes");
    assert!(first.is_err(), "stub closes the stream after the handshake");
    assert_eq!(host_rx.await.unwrap(), format!("{DOMAIN_HOST}:{port}"));
    let listener = server.await.unwrap();

    set_net_local(&spec, false);
    assert_private_target(
        events
            .run_websocket(&spec, &mut receiver, &mut failures)
            .await,
        "reconnect after revoke",
    );
    assert!(
        tokio::time::timeout(NO_CONNECTION_WAIT, listener.accept())
            .await
            .is_err(),
        "a denied reconnect must not reach the local service"
    );
    assert_eq!(calls.load(Ordering::SeqCst), ATTEMPTS);
}

/// SSE 真实路径：未授权时不连回环；授权后照常建连。
#[tokio::test]
async fn sse_loopback_requires_net_local() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (root, spec) = fixture(
        &format!("http://{address}/stream"),
        PluginEventChannelKind::Sse,
    );
    let events = service(&root, system_lookup());
    let (_cancel, mut receiver) = watch::channel(false);
    let mut failures = 0;
    let mut last_event_id = None;

    assert_private_target(
        events
            .run_sse(&spec, &mut receiver, &mut failures, &mut last_event_id)
            .await,
        "sse loopback without net.local",
    );
    assert!(
        tokio::time::timeout(NO_CONNECTION_WAIT, listener.accept())
            .await
            .is_err(),
        "no connection may reach the local service"
    );

    set_net_local(&spec, true);
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buffer = [0_u8; 1024];
        let _ = socket.read(&mut buffer).await;
        socket
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 0\r\n\r\n",
            )
            .await
            .unwrap();
    });
    let outcome = tokio::time::timeout(
        TEST_DEADLINE,
        events.run_sse(&spec, &mut receiver, &mut failures, &mut last_event_id),
    )
    .await
    .expect("granted SSE connection finishes once the stub closes");
    let error = outcome.unwrap_err();
    assert!(
        !error.starts_with(PLUGIN_HOST_NET_PRIVATE_TARGET),
        "{error}"
    );
    server.await.unwrap();
}
