//! 局域网 WSS：TLS 握手 → WebSocket → 配对或挑战应答 → 在线会话（§4.2–4.4、§6）。
//! 中转会话在 Noise 通道建好后从 [`serve`] 进来，配对、鉴权与业务分发和局域网共用。
use std::net::SocketAddr;
use std::time::Duration;

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_rustls::TlsAcceptor;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

use super::auth;
use super::devices::{clean_name, MobileDevice};
use super::events::{MobileInboundPayload, MobilePairRequestPayload, MobilePairResolvedPayload};
use super::handshake::PathCheck;
use super::ledger::{add_device, LEDGER_FULL};
use super::link::{Inbound, Link};
use super::origin::{phone_key, release_token, Origin};
use super::protocol::{types, Caps, Frame, MAX_INBOUND_FRAME_BYTES};
use super::service::{
    self, computer_body, device_secret, emit_devices_changed, now_ms, now_secs, touch_device,
    CloseReason, Session, SERVICE,
};
use super::{download, flavor_view as view, phone_cards as cards, push, relay_host, upload};
use crate::ipc::constants::events;

pub const WS_PATH: &str = "/companion/v1";
/// TLS + WebSocket + 第一帧必须在这段时间内完成。
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// 本机用户确认配对的时限，超时按拒绝。
const CONFIRM_TIMEOUT: Duration = Duration::from_secs(60);
const PING_EVERY: Duration = Duration::from_secs(25);
const IDLE_LIMIT: Duration = Duration::from_secs(60);

pub(super) fn spawn_accept_loop(
    socket: TcpListener,
    acceptor: TlsAcceptor,
    fingerprint: String,
    mut stop: watch::Receiver<bool>,
) {
    crate::runtime::spawn_background(async move {
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                accepted = socket.accept() => {
                    let Ok((stream, peer)) = accepted else { continue };
                    if SERVICE.banned(peer.ip(), now_ms()) {
                        continue;
                    }
                    let (acceptor, fingerprint) = (acceptor.clone(), fingerprint.clone());
                    crate::runtime::spawn_background(async move {
                        handle_connection(stream, peer, acceptor, fingerprint).await;
                    });
                }
            }
        }
        // 监听停了，在线的也一并断开：关掉渠道就不该再有任何手机连着。
        SERVICE.close_all(CloseReason::Disabled);
    });
}

async fn handle_connection(
    stream: TcpStream,
    peer: SocketAddr,
    acceptor: TlsAcceptor,
    fingerprint: String,
) {
    let Some((ws, first)) = open(stream, &acceptor).await else {
        SERVICE.record_failure(peer.ip(), now_ms());
        return;
    };
    serve(ws, first, Origin::lan(peer, fingerprint)).await;
}

/// 第一帧之后：配对或挑战应答，成功即进在线会话。失败按来源地址计入防爆破表。
pub(super) async fn serve(mut ws: Link, first: Frame, origin: Origin) {
    let device = match first.kind.as_str() {
        types::PAIR_HELLO => pair(&mut ws, &first, &origin).await,
        types::AUTH_HELLO => authenticate(&mut ws, &first, &origin).await,
        _ => None,
    };
    let Some(device) = device else {
        origin.record_failure();
        ws.close().await;
        return;
    };
    run_session(ws, device, &origin.fingerprint, Caps::of(&first)).await;
}

/// TLS → WebSocket（校验路径与帧大小）→ 第一帧，整体限时。
async fn open(stream: TcpStream, acceptor: &TlsAcceptor) -> Option<(Link, Frame)> {
    tokio::time::timeout(HANDSHAKE_TIMEOUT, async {
        let tls = acceptor.accept(stream).await.ok()?;
        let config = WebSocketConfig {
            max_message_size: Some(MAX_INBOUND_FRAME_BYTES),
            max_frame_size: Some(MAX_INBOUND_FRAME_BYTES),
            ..WebSocketConfig::default()
        };
        let ws = tokio_tungstenite::accept_hdr_async_with_config(tls, PathCheck, Some(config))
            .await
            .ok()?;
        let mut ws = Link::Lan(Box::new(ws));
        let first = ws.next_frame().await?;
        Some((ws, first))
    })
    .await
    .ok()
    .flatten()
}

async fn send(ws: &mut Link, frame: Frame) -> bool {
    ws.send(frame).await
}

fn pending_body() -> serde_json::Value {
    serde_json::json!({ "computer": computer_body() })
}

fn rejected(reason: &str) -> Frame {
    Frame::new(
        types::PAIR_REJECTED,
        serde_json::json!({ "reason": reason }),
    )
}

// ── 首次配对 ───────────────────────────────────────────────

async fn pair(ws: &mut Link, hello: &Frame, origin: &Origin) -> Option<MobileDevice> {
    let presented = hello.str_field("token").unwrap_or_default().to_owned();
    // 对的令牌挂起等本机确认，允许后才核销；错的当场作废（token.rs）。
    let Some(generation) = origin.hold_token(&presented) else {
        send(ws, rejected("token_invalid")).await;
        return None;
    };
    let info = hello.body.get("device").cloned().unwrap_or_default();
    let field = |key: &str| clean_name(info.get(key).and_then(|v| v.as_str()).unwrap_or_default());
    let name = Some(field("name"))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "iPhone".into());
    let request_id = uuid::Uuid::new_v4().to_string();
    let (decide, decision) = oneshot::channel();
    SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(request_id.clone(), decide);
    let _ = crate::host::emit(
        events::MOBILE_PAIR_REQUEST,
        MobilePairRequestPayload {
            request_id: request_id.clone(),
            name: name.clone(),
            model: field("model"),
            os: field("os"),
            address: origin.address.clone(),
            via: origin.via.into(),
            expires_at: now_ms() + CONFIRM_TIMEOUT.as_millis() as i64,
        },
    );
    send(ws, Frame::new(types::PAIR_PENDING, pending_body())).await;

    let allowed = tokio::time::timeout(CONFIRM_TIMEOUT, decision).await;
    SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&request_id);
    release_token(generation, matches!(allowed, Ok(Ok(true))));
    let resolved = |outcome: &str, device_id: Option<String>| {
        let _ = crate::host::emit(
            events::MOBILE_PAIR_RESOLVED,
            MobilePairResolvedPayload {
                request_id: request_id.clone(),
                outcome: outcome.into(),
                device_id,
            },
        );
    };
    match allowed {
        Ok(Ok(true)) => {}
        Ok(_) => {
            resolved("rejected", None);
            send(ws, rejected("denied")).await;
            return None;
        }
        Err(_) => {
            resolved("timeout", None);
            send(ws, rejected("timeout")).await;
            return None;
        }
    }

    let now = now_secs();
    let device = MobileDevice {
        device_id: format!("dev_{}", auth::random_b64(12)),
        name,
        model: field("model"),
        os: field("os"),
        paired_at: now,
        last_seen_at: now,
    };
    let secret = auth::random_b64(auth::SECRET_BYTES);
    if let Err(reason) = add_device(device.clone(), &secret, phone_key(ws, hello)).await {
        tracing::warn!(%reason, "mobile companion: could not save paired device");
        resolved("failed", None);
        let reason = if reason == LEDGER_FULL {
            LEDGER_FULL
        } else {
            "internal"
        };
        send(ws, rejected(reason)).await;
        return None;
    }
    let accepted = send(
        ws,
        Frame::new(
            types::PAIR_ACCEPTED,
            serde_json::json!({
                "device_id": device.device_id,
                "device_secret": secret,
                "device": device,
                "computer": service::accepted_computer().await,
                "relay": relay_host::accepted_body(&device.device_id),
                "features": view::phone_features(),
            }),
        ),
    )
    .await;
    if !accepted {
        // 手机没收到密钥，留着这条记录它也永远连不上。
        let _ = service::revoke_device(&device.device_id).await;
        resolved("failed", None);
        return None;
    }
    resolved("accepted", Some(device.device_id.clone()));
    emit_devices_changed();
    Some(device)
}

// ── 重连 ───────────────────────────────────────────────────

async fn authenticate(ws: &mut Link, hello: &Frame, origin: &Origin) -> Option<MobileDevice> {
    let device_id = hello.str_field("device_id").unwrap_or_default().to_owned();
    let admitted = origin.admits(&device_id, ws.phone_static());
    let Some((device, secret)) = device_secret(&device_id).await.filter(|_| admitted) else {
        // 查无此设备 = 已吊销或从没配过；中转上票据 / 手机公钥对不上同样按吊销（§4.5）。
        send(
            ws,
            Frame::new(
                types::AUTH_FAILED,
                serde_json::json!({ "reason": "revoked" }),
            ),
        )
        .await;
        return None;
    };
    let nonce = auth::random_b64(auth::NONCE_BYTES);
    send(
        ws,
        Frame::new(types::AUTH_CHALLENGE, serde_json::json!({ "nonce": nonce })),
    )
    .await;
    let response = tokio::time::timeout(HANDSHAKE_TIMEOUT, ws.next_frame())
        .await
        .ok()??;
    let mac = response.str_field("mac").unwrap_or_default();
    let binding = ws.binding(&origin.fingerprint);
    if response.kind != types::AUTH_RESPONSE || !auth::verify(&secret, &nonce, &binding, mac) {
        send(
            ws,
            Frame::new(
                types::AUTH_FAILED,
                serde_json::json!({ "reason": "bad_mac" }),
            ),
        )
        .await;
        return None;
    }
    touch_device(&device.device_id).await;
    send(
        ws,
        Frame::new(
            types::AUTH_OK,
            serde_json::json!({ "device": device, "computer": computer_body(), "features": view::phone_features() }),
        ),
    )
    .await
    .then_some(device)
}

// ── 在线会话 ───────────────────────────────────────────────

async fn run_session(mut ws: Link, dev: MobileDevice, fp: &str, caps: Caps) {
    let device_id = dev.device_id.clone();
    let (conn_id, origin) = super::thread_safety_flow::session(&device_id, &ws, fp);
    let (tx, mut outbound) = mpsc::unbounded_channel::<Message>();
    let (close, mut closing) = watch::channel(None);
    {
        let mut sessions = SERVICE.sessions.lock().unwrap_or_else(|e| e.into_inner());
        // 同一台手机重连：旧连接让位。
        if let Some(old) = sessions.insert(device_id.clone(), Session { conn_id, tx, close }) {
            let _ = old.close.send(Some(CloseReason::Replaced));
        }
    }
    let _caps = cards::session(&device_id, conn_id, caps);
    emit_devices_changed();
    tracing::info!(device_id, "mobile companion session opened");

    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await;
    let mut last_inbound = tokio::time::Instant::now();
    // 断开原因只用于排查（谁先断、为什么），不发给手机。
    let cause: String = loop {
        tokio::select! {
            changed = closing.changed() => {
                let reason = if changed.is_ok() { *closing.borrow() } else { None };
                if reason == Some(CloseReason::Revoked) {
                    send(&mut ws, Frame::new(types::SESSION_REVOKED, serde_json::json!({}))).await;
                }
                break format!("host:{reason:?}");
            }
            Some(message) = outbound.recv() => {
                if let Err(error) = ws.send_message(message).await { break format!("send_failed:{error}"); }
            }
            _ = ping.tick() => {
                if last_inbound.elapsed() > IDLE_LIMIT { break "idle_timeout".into(); }
                if !send(&mut ws, Frame::new(types::PING, serde_json::json!({}))).await {
                    break "ping_failed".into();
                }
            }
            incoming = ws.recv() => {
                // 中转 4001 peer_gone / 1000 与局域网断线一样只是结束会话，不吊销设备。
                if let Inbound::Closed(cause) = incoming { break cause; }
                last_inbound = tokio::time::Instant::now();
                let Inbound::Frame(frame) = incoming else { continue };
                if !match super::thread_safety_flow::intercept(&origin.0, &mut ws, &frame).await { Some(keep) => keep, None => handle_frame(&device_id, &mut ws, frame).await } { break "handler".into(); }
            }
        }
    };
    ws.close().await;
    {
        let mut sessions = SERVICE.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if sessions
            .get(&device_id)
            .is_some_and(|s| s.conn_id == conn_id)
        {
            sessions.remove(&device_id);
        }
    }
    touch_device(&device_id).await;
    emit_devices_changed();
    tracing::info!(device_id, cause = %cause, "mobile companion session closed");
}

/// 返回 false 表示要断开。
async fn handle_frame(device_id: &str, ws: &mut Link, frame: Frame) -> bool {
    match frame.kind.as_str() {
        types::PING => send(ws, Frame::new(types::PONG, serde_json::json!({}))).await,
        types::PONG | types::ACK => true,
        push::PUSH_TOKEN_FRAME => super::push_route::on_token_frame(device_id, &frame).await,
        kind if cards::is_submit(kind) => cards::on_submit(device_id, ws, frame).await,
        // 文件分块在宿主里收齐，不经前端。
        kind if upload::is_file_frame(kind) => {
            let inbox = upload::inbox_dir(&crate::host::app_state().user_root());
            send(ws, upload::handle(device_id, &frame, &inbox)).await
        }
        // 产物下载同样在宿主里按块取，不经前端；云盘下载要登录态，转给前端。
        kind if download::is_download_frame(kind) && !download::is_cloud(&frame) => {
            let state = crate::host::app_state();
            send(ws, download::handle(state, device_id, &frame).await).await
        }
        kind if view::accepts_business(kind, download::is_cloud(&frame)) => {
            if frame.id.is_empty() {
                return send(
                    ws,
                    Frame::ack_err("", "bad_request", "frame id is required"),
                )
                .await;
            }
            // 与 commands::mobile_ack 的失败告警按 frame_id 对照，查得出是哪类请求失败。
            tracing::debug!(kind = %frame.kind, frame_id = %frame.id, "mobile companion request received");
            let mut body = frame.body;
            if let Err(missing) = upload::resolve_attachments(device_id, &mut body) {
                let message = format!("attachment {missing} was not uploaded");
                return send(ws, Frame::ack_err(&frame.id, "not_found", &message)).await;
            }
            let payload = MobileInboundPayload {
                device_id: device_id.to_owned(),
                frame_id: frame.id.clone(),
                kind: frame.kind.clone(),
                body,
            };
            // 交给登记的处理方（图形版：前端；纯终端宿主：当场回 desktop_unavailable）。
            match super::business::deliver(payload) {
                Some(reply) => send(ws, reply).await,
                None => true,
            }
        }
        _ => {
            send(
                ws,
                Frame::ack_err(&frame.id, "unsupported", "unknown frame type"),
            )
            .await
        }
    }
}

#[cfg(test)]
mod tests {
    //! 端到端：真实的 TCP + rustls + tungstenite，客户端只认二维码里的指纹（与手机端同一种校验）。
    use std::sync::Arc;

    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::WebSocketStream;

    use tokio_rustls::rustls;
    use tokio_rustls::rustls::client::danger::{
        HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
    };
    use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
    use tokio_rustls::rustls::{DigitallySignedStruct, SignatureScheme};

    use super::*;
    use crate::mobile::identity::{fingerprint_of, Identity};

    #[derive(Debug)]
    struct Pinned(String, Arc<rustls::crypto::CryptoProvider>);

    impl ServerCertVerifier for Pinned {
        fn verify_server_cert(
            &self,
            end_entity: &CertificateDer<'_>,
            _: &[CertificateDer<'_>],
            _: &ServerName<'_>,
            _: &[u8],
            _: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            if fingerprint_of(end_entity) == self.0 {
                Ok(ServerCertVerified::assertion())
            } else {
                Err(rustls::Error::General("fingerprint mismatch".into()))
            }
        }
        fn verify_tls12_signature(
            &self,
            message: &[u8],
            cert: &CertificateDer<'_>,
            dss: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls12_signature(
                message,
                cert,
                dss,
                &self.1.signature_verification_algorithms,
            )
        }
        fn verify_tls13_signature(
            &self,
            message: &[u8],
            cert: &CertificateDer<'_>,
            dss: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls13_signature(
                message,
                cert,
                dss,
                &self.1.signature_verification_algorithms,
            )
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.1.signature_verification_algorithms.supported_schemes()
        }
    }

    async fn connect(
        port: u16,
        fingerprint: &str,
        path: &str,
    ) -> Result<WebSocketStream<tokio_rustls::client::TlsStream<TcpStream>>, String> {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Pinned(fingerprint.into(), provider)))
            .with_no_client_auth();
        let tcp = TcpStream::connect(("127.0.0.1", port))
            .await
            .map_err(|e| e.to_string())?;
        let tls = tokio_rustls::TlsConnector::from(Arc::new(config))
            .connect(ServerName::try_from("stabledge.local").unwrap(), tcp)
            .await
            .map_err(|e| e.to_string())?;
        let url = format!("wss://stabledge.local:{port}{path}");
        tokio_tungstenite::client_async(url, tls)
            .await
            .map(|(ws, _)| ws)
            .map_err(|e| e.to_string())
    }

    async fn serve_once(identity: &Identity) -> (u16, tokio::task::JoinHandle<Option<Frame>>) {
        let acceptor = TlsAcceptor::from(identity.server_config().unwrap());
        let socket = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = socket.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (stream, _) = socket.accept().await.ok()?;
            let (mut ws, first) = open(stream, &acceptor).await?;
            send(&mut ws, Frame::new(types::PONG, serde_json::json!({}))).await;
            Some(first)
        });
        (port, task)
    }

    #[tokio::test]
    async fn pinned_client_completes_tls_and_websocket() {
        let identity = Identity::generate("Mac").unwrap();
        let (port, server) = serve_once(&identity).await;
        let mut ws = connect(port, &identity.fingerprint, WS_PATH)
            .await
            .expect("connect");
        let hello = Frame::new(types::PAIR_HELLO, serde_json::json!({ "token": "t" }));
        ws.send(Message::Text(hello.encode())).await.unwrap();
        let first = server.await.unwrap().expect("server saw the first frame");
        assert_eq!(first.kind, types::PAIR_HELLO);
        assert_eq!(first.str_field("token"), Some("t"));
        let Some(Ok(Message::Text(reply))) = ws.next().await else {
            panic!("no reply");
        };
        assert_eq!(Frame::decode(&reply).unwrap().kind, types::PONG);
    }

    #[tokio::test]
    async fn wrong_fingerprint_is_refused_by_the_client() {
        let identity = Identity::generate("Mac").unwrap();
        let (port, server) = serve_once(&identity).await;
        let other = Identity::generate("Mac").unwrap();
        assert!(connect(port, &other.fingerprint, WS_PATH).await.is_err());
        assert!(server.await.unwrap().is_none());
    }

    #[tokio::test]
    async fn unknown_path_is_rejected() {
        let identity = Identity::generate("Mac").unwrap();
        let (port, server) = serve_once(&identity).await;
        assert!(connect(port, &identity.fingerprint, "/other")
            .await
            .is_err());
        assert!(server.await.unwrap().is_none());
    }
}
