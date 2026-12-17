//! 鉴权与在线会话共用的传输层：局域网 WSS（文本帧）或中转 Noise 通道（加密二进制记录）。
//!
//! 帧格式两边完全相同（`protocol.rs`），配对 / 挑战应答 / 业务分发只认 [`Link`]，不关心底下走哪条路。
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

use super::protocol::Frame;
use super::relay::noise::Key32;
use super::relay::session::NoiseChannel;

pub(super) type LanWs = WebSocketStream<tokio_rustls::server::TlsStream<TcpStream>>;

pub(super) enum Link {
    Lan(Box<LanWs>),
    Relay(Box<NoiseChannel>),
}

/// 一次读到的东西。`Closed` 带断开原因，只进日志。
pub(super) enum Inbound {
    Frame(Frame),
    /// WS 层 ping / pong：只刷新空闲计时。
    Keepalive,
    /// 读到了但不是合法帧：会话里跳过，握手阶段按失败处理。
    Undecodable,
    Closed(String),
}

impl Link {
    /// 取消安全：可以放进 `select!`（中转侧的分片重组状态存在通道里）。
    pub async fn recv(&mut self) -> Inbound {
        match self {
            Self::Lan(ws) => match ws.next().await {
                Some(Ok(Message::Text(text))) => decode(text.as_bytes()),
                Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => Inbound::Keepalive,
                Some(Ok(Message::Close(frame))) => Inbound::Closed(format!("peer_close:{frame:?}")),
                Some(Ok(other)) => Inbound::Closed(format!("unexpected:{}", other.len())),
                Some(Err(error)) => Inbound::Closed(format!("read_error:{error}")),
                None => Inbound::Closed("eof".into()),
            },
            Self::Relay(channel) => match channel.recv_frame().await {
                Ok(bytes) => decode(&bytes),
                Err(error) => Inbound::Closed(format!("relay:{error}")),
            },
        }
    }

    /// 握手阶段的下一帧；坏帧、二进制、断开都当连接作废。
    pub async fn next_frame(&mut self) -> Option<Frame> {
        loop {
            match self.recv().await {
                Inbound::Frame(frame) => return Some(frame),
                Inbound::Keepalive => continue,
                Inbound::Undecodable | Inbound::Closed(_) => return None,
            }
        }
    }

    pub async fn send(&mut self, frame: Frame) -> bool {
        self.send_text(frame.encode()).await.is_ok()
    }

    /// 在线会话的出站队列里只有文本帧（[`super::service::MobileService::push`]）。
    pub async fn send_message(&mut self, message: Message) -> Result<(), String> {
        match message {
            Message::Text(text) => self.send_text(text).await,
            _ => Ok(()),
        }
    }

    async fn send_text(&mut self, text: String) -> Result<(), String> {
        match self {
            Self::Lan(ws) => ws
                .send(Message::Text(text))
                .await
                .map_err(|error| error.to_string()),
            Self::Relay(channel) => channel
                .send_frame(text.as_bytes())
                .await
                .map_err(|error| error.to_string()),
        }
    }

    pub async fn close(&mut self) {
        match self {
            Self::Lan(ws) => {
                // 显式解到 WebSocketStream，调用其固有 close(frame)，避免落到 Box 上的 SinkExt::close。
                let _ = (**ws).close(None).await;
            }
            Self::Relay(channel) => channel.shutdown().await,
        }
    }

    /// 挑战应答 MAC 绑定的通道标识：局域网是证书指纹，中转是 `noise:` + 握手哈希。
    pub fn binding(&self, fingerprint: &str) -> String {
        match self {
            Self::Lan(_) => fingerprint.to_owned(),
            Self::Relay(channel) => channel.binding(),
        }
    }

    /// 中转握手里拿到的手机静态公钥；局域网没有。
    pub fn phone_static(&self) -> Option<Key32> {
        match self {
            Self::Lan(_) => None,
            Self::Relay(channel) => Some(channel.remote_static()),
        }
    }
}

fn decode(bytes: &[u8]) -> Inbound {
    std::str::from_utf8(bytes)
        .ok()
        .and_then(Frame::decode)
        .map_or(Inbound::Undecodable, Inbound::Frame)
}
