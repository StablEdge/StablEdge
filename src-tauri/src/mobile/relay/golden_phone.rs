//! 金样回放的手机侧：读脱敏金样、扮演 Noise 发起方、按记录收发并逐帧断言只占 1 片。
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use super::constants::{NOISE_BINDING_PREFIX, NOISE_MSG2_PAYLOAD, PATH_RV_ACCEPT, RECORD_FLAG_FIN};
use super::fake_relay::{accept_signed, ServerWs, TEST_RV_ID};
use super::noise::tests::Initiator;
use super::noise::{prologue, random_key, CipherState, Key32};
use super::record::{split_frame, Reassembler};
use super::sign::b64u;
use crate::mobile::auth;
use crate::mobile::protocol::{types, Frame};

const GOLDEN: &str =
    include_str!("../../../tests/fixtures/relay/golden-relay-test-2026-10-31.json");
pub const P2D: &str = "p2d";
pub const D2P: &str = "d2p";
/// 桌面宿主自己发的帧；金样里其余 d2p 帧都由前端经会话队列下发。
const DESK_GENERATED: &[&str] = &[
    types::PONG,
    types::PAIR_PENDING,
    types::PAIR_ACCEPTED,
    types::PAIR_REJECTED,
    types::AUTH_CHALLENGE,
    types::AUTH_OK,
    types::AUTH_FAILED,
];
/// 「未经允许不发 pair.accepted」：pair.pending 之后静候这么久，期间不得再收到任何帧。
const QUIET: Duration = Duration::from_millis(200);
/// 发完关闭帧后等对端回关闭帧的上限；对端已先关时直接放弃。
const CLOSE_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Deserialize)]
pub struct Step {
    pub dir: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub bytes: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoldenSession {
    pub tag: String,
    pub close: u16,
    pub handshake: Vec<Step>,
    pub script: Vec<Step>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Golden {
    pub device_id: String,
    pub pair: GoldenSession,
    pub device: GoldenSession,
    pub reconnect: GoldenSession,
}

pub fn golden() -> Golden {
    serde_json::from_str(GOLDEN).expect("golden fixture")
}

/// 占位业务帧：`pad` 撑到金样记录的字节量级。
pub fn filler(kind: &str, bytes: usize) -> Frame {
    Frame::new(kind, serde_json::json!({ "pad": "x".repeat(bytes) }))
}

pub struct Phone {
    ws: ServerWs,
    send: CipherState,
    recv: CipherState,
    reassembler: Reassembler,
    binding: String,
    closed: Option<u16>,
}

/// 中转收下桌面的 accept：发 ready，手机以发起方完成 Noise_IK。
pub async fn join(listener: &TcpListener, phone_static: Key32, desktop_pub: Key32) -> Phone {
    let (mut ws, _) = accept_signed(listener, PATH_RV_ACCEPT).await;
    ws.send(Message::Text(r#"{"t":"ready"}"#.into()))
        .await
        .expect("ready");
    let mut initiator = Initiator::new(
        phone_static,
        random_key(),
        desktop_pub,
        &prologue(TEST_RV_ID),
    );
    ws.send(Message::Binary(initiator.write_message_1(b"{}")))
        .await
        .expect("msg1");
    let msg2 = loop {
        match ws.next().await.expect("open").expect("ok") {
            Message::Binary(bytes) => break bytes,
            Message::Close(_) => panic!("desktop closed during handshake"),
            _ => {}
        }
    };
    let (payload, send, recv, h) = initiator.read_message_2(&msg2);
    assert_eq!(payload, NOISE_MSG2_PAYLOAD);
    Phone {
        ws,
        send,
        recv,
        reassembler: Reassembler::default(),
        binding: format!("{NOISE_BINDING_PREFIX}{}", b64u(&h)),
        closed: None,
    }
}

impl Phone {
    pub fn binding(&self) -> &str {
        &self.binding
    }

    pub async fn send(&mut self, frame: &Frame) {
        let records = split_frame(frame.encode().as_bytes()).expect("split");
        assert_eq!(records.len(), 1, "{} must fit in one record", frame.kind);
        let sealed = self.send.encrypt_with_ad(&[], &records[0]).expect("seal");
        self.ws.send(Message::Binary(sealed)).await.expect("send");
    }

    /// 下一帧；桌面关闭返回 None。桌面发来的每条记录都必须带 FIN（1 帧 1 片）。
    pub async fn recv(&mut self) -> Option<Frame> {
        loop {
            let sealed = match self.ws.next().await {
                Some(Ok(Message::Binary(bytes))) => bytes,
                Some(Ok(Message::Close(frame))) => {
                    self.closed = frame.map(|f| u16::from(f.code));
                    return None;
                }
                Some(Err(_)) | None => return None,
                Some(Ok(_)) => continue,
            };
            let record = self.recv.decrypt_with_ad(&[], &sealed).expect("open");
            assert_eq!(
                record.first().copied().unwrap_or_default() & RECORD_FLAG_FIN,
                RECORD_FLAG_FIN,
                "desktop frames must be single-record"
            );
            let bytes = self.reassembler.feed(&record).expect("record")?;
            let text = std::str::from_utf8(&bytes).expect("utf8");
            return Some(Frame::decode(text).expect("frame"));
        }
    }

    pub async fn expect(&mut self, kind: &str) -> Frame {
        let frame = self
            .recv()
            .await
            .unwrap_or_else(|| panic!("closed before {kind}"));
        assert_eq!(frame.kind, kind);
        frame
    }

    /// 读到桌面关闭为止（途中不得再有帧），返回关闭码。
    pub async fn closed_by_desktop(&mut self) -> Option<u16> {
        if let Some(frame) = self.recv().await {
            panic!("unexpected {} after the session ended", frame.kind);
        }
        self.closed
    }

    /// 期间不得收到任何帧（桌面在等本机确认）。
    pub async fn assert_quiet(&mut self) {
        let early = tokio::time::timeout(QUIET, self.recv()).await;
        assert!(
            early.is_err(),
            "desktop sent a frame before the user allowed"
        );
    }

    /// 中转侧关掉数据连接（4001 peer_gone / 1000）。
    pub async fn close(mut self, code: u16) {
        let frame = CloseFrame {
            code: CloseCode::from(code),
            reason: "".into(),
        };
        let _ = self.ws.send(Message::Close(Some(frame))).await;
        let _ = tokio::time::timeout(CLOSE_WAIT, self.ws.next()).await;
    }
}

/// 手机这一侧的会话上下文：令牌、配对拿到的设备凭据、本次挑战。
pub struct PhoneState {
    pub token: String,
    pub device_id: String,
    pub secret: String,
    pub nonce: String,
    /// pair.pending 后替本机用户做的决定，经 `allow` 交给桌面侧。
    pub decision: bool,
    pub allow: mpsc::UnboundedSender<bool>,
}

impl PhoneState {
    /// 同一台手机的另一次连接（或冒名者）：凭据照抄，挑战另取。
    pub fn clone_ids(&self) -> Self {
        Self {
            token: self.token.clone(),
            device_id: self.device_id.clone(),
            secret: self.secret.clone(),
            nonce: String::new(),
            decision: self.decision,
            allow: self.allow.clone(),
        }
    }

    fn build(&self, phone: &Phone, step: &Step) -> Frame {
        match step.kind.as_str() {
            types::PAIR_HELLO => Frame::new(
                types::PAIR_HELLO,
                serde_json::json!({
                    "token": self.token,
                    "device": { "name": "iPhone", "model": "iPhone", "os": "iOS" },
                }),
            ),
            types::AUTH_HELLO => Frame::new(
                types::AUTH_HELLO,
                serde_json::json!({ "device_id": self.device_id }),
            ),
            types::AUTH_RESPONSE => {
                let mac = auth::compute(&self.secret, &self.nonce, phone.binding()).expect("mac");
                Frame::new(types::AUTH_RESPONSE, serde_json::json!({ "mac": mac }))
            }
            kind => filler(kind, step.bytes),
        }
    }

    async fn observe(&mut self, phone: &mut Phone, frame: &Frame) {
        match frame.kind.as_str() {
            types::PAIR_PENDING => {
                // 短码不带电脑名：确认等待页靠 `pair.pending.computer` 显示（B1 文档 §2 第 6 步）。
                assert!(frame.body["computer"]["name"]
                    .as_str()
                    .is_some_and(|n| !n.is_empty()));
                phone.assert_quiet().await;
                self.allow.send(self.decision).expect("decide");
            }
            types::PAIR_ACCEPTED => {
                // 短码不带 `k`：桌面 Noise 公钥随 `relay.noise_key` 下发。
                let noise_key = frame.body["relay"]["noise_key"]
                    .as_str()
                    .unwrap_or_default();
                assert_eq!(noise_key.len(), 43, "pair.accepted.relay.noise_key");
                // 短码只带 F 的前 16 字节：完整 F 随 `computer.fingerprint` 下发。
                let full_f = frame.body["computer"]["fingerprint"]
                    .as_str()
                    .unwrap_or_default();
                assert!(
                    crate::mobile::payload_short::prefix16(full_f).is_some(),
                    "{full_f}"
                );
                self.device_id = frame.str_field("device_id").expect("id").to_owned();
                self.secret = frame.str_field("device_secret").expect("secret").to_owned();
            }
            types::AUTH_CHALLENGE => {
                self.nonce = frame.str_field("nonce").expect("nonce").to_owned();
            }
            _ => {}
        }
    }

    /// 按金样逐步走：p2d 由手机发；d2p 必须按顺序收到同类型帧，其中前端下发的先经
    /// `frontend` 推进桌面会话队列。返回收到的帧。
    pub async fn walk(
        &mut self,
        phone: &mut Phone,
        steps: &[Step],
        frontend: &dyn Fn(Frame),
    ) -> Vec<Frame> {
        let mut received = Vec::new();
        for step in steps {
            if step.dir == P2D {
                let frame = self.build(phone, step);
                phone.send(&frame).await;
                continue;
            }
            assert_eq!(step.dir, D2P, "fixture direction");
            if !DESK_GENERATED.contains(&step.kind.as_str()) {
                frontend(filler(&step.kind, step.bytes));
            }
            let frame = phone.expect(&step.kind).await;
            assert!(frame.encode().len() >= step.bytes, "{} size", step.kind);
            self.observe(phone, &frame).await;
            received.push(frame);
        }
        received
    }
}
