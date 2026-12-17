//! 桌面侧数据会话（relay-service.md §4.2、§4.5–4.6）：拨 `/v1/rv/accept` → 等文本 `ready` →
//! 以响应方完成 Noise_IK → 之后每条二进制 WS 消息是一条 transport 密文（flags ‖ chunk）。
//!
//! accept 连接一会话一条，任何关闭都不重拨（§4.2.1），上层只结束会话。
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

use super::constants::{
    HANDSHAKE_TIMEOUT_SECS, MSG_READY, NOISE_BINDING_PREFIX, NOISE_MAX_MESSAGE, NOISE_MSG2_PAYLOAD,
    PARAM_RV_ID, PARAM_SID, PATH_RV_ACCEPT, READY_TIMEOUT_SECS,
};
use super::dial::{DialError, RelayWs, Signer};
use super::noise::{prologue, Key32, NoiseError, Responder, Transport};
use super::record::{split_frame, Reassembler, RecordError};
use super::sign::b64u;

#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    #[error(transparent)]
    Dial(#[from] DialError),
    #[error("relay session timed out")]
    Timeout,
    #[error("relay session protocol violation: {0}")]
    Protocol(&'static str),
    #[error(transparent)]
    Noise(#[from] NoiseError),
    #[error(transparent)]
    Record(#[from] RecordError),
    #[error("relay session closed")]
    Closed,
    #[error("relay session io: {0}")]
    Io(String),
}

impl SessionError {
    /// 计入防爆破表的失败（§4.2）：握手阶段的密文错误或超时，由对端行为导致。
    pub fn counts_as_failure(&self) -> bool {
        matches!(self, Self::Noise(_) | Self::Timeout | Self::Protocol(_))
    }
}

#[derive(Deserialize)]
struct TextMessage {
    t: String,
}

/// 已握手的加密通道。`recv_frame` 只在 `ws.next()` 上等待，可放进 `select!`（取消安全）。
pub struct NoiseChannel {
    ws: RelayWs,
    transport: Transport,
    reassembler: Reassembler,
}

impl NoiseChannel {
    /// 鉴权 MAC 的通道绑定串 `"noise:" ‖ b64u(h)`，取代局域网的证书指纹。
    pub fn binding(&self) -> String {
        format!(
            "{NOISE_BINDING_PREFIX}{}",
            b64u(&self.transport.handshake_hash)
        )
    }

    /// 手机静态公钥；d: 会话须与设备记录比对。
    pub fn remote_static(&self) -> Key32 {
        self.transport.remote_static
    }

    /// 发送一条应用帧：按 §4.6 分片，每片一条二进制 WS 消息。
    pub async fn send_frame(&mut self, frame: &[u8]) -> Result<(), SessionError> {
        for record in split_frame(frame)? {
            let sealed = self.transport.send.encrypt_with_ad(&[], &record)?;
            self.ws
                .send(Message::Binary(sealed))
                .await
                .map_err(|error| SessionError::Io(error.to_string()))?;
        }
        Ok(())
    }

    /// 收下一条完整应用帧；对端关闭返回 `Err(Closed)`。拼接后的文本消息按协议违规断开。
    pub async fn recv_frame(&mut self) -> Result<Vec<u8>, SessionError> {
        loop {
            let message = match self.ws.next().await {
                Some(Ok(message)) => message,
                Some(Err(error)) => return Err(SessionError::Io(error.to_string())),
                None => return Err(SessionError::Closed),
            };
            match message {
                Message::Binary(sealed) => {
                    let record = self.transport.recv.decrypt_with_ad(&[], &sealed)?;
                    if let Some(frame) = self.reassembler.feed(&record)? {
                        return Ok(frame);
                    }
                }
                Message::Close(_) => return Err(SessionError::Closed),
                Message::Text(_) => return Err(SessionError::Protocol("text after ready")),
                _ => {}
            }
        }
    }

    /// 桌面主动结束会话（被同设备新会话顶替、配对被拒等）：发 1000，与金样一致，中转据此转告手机。
    pub async fn shutdown(&mut self) {
        let normal = CloseFrame {
            code: CloseCode::Normal,
            reason: "".into(),
        };
        let _ = self.ws.close(Some(normal)).await;
    }
}

async fn wait_ready(ws: &mut RelayWs) -> Result<(), SessionError> {
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(text))) => {
                let ready = serde_json::from_str::<TextMessage>(&text)
                    .is_ok_and(|message| message.t == MSG_READY);
                if ready {
                    return Ok(());
                }
            }
            Some(Ok(Message::Binary(_))) => {
                return Err(SessionError::Protocol("binary before ready"))
            }
            Some(Ok(Message::Close(_))) | None => return Err(SessionError::Closed),
            Some(Err(error)) => return Err(SessionError::Io(error.to_string())),
            Some(Ok(_)) => {}
        }
    }
}

async fn handshake(
    ws: &mut RelayWs,
    static_private: Key32,
    rv_id: &str,
) -> Result<Transport, SessionError> {
    let msg1 = loop {
        match ws.next().await {
            Some(Ok(Message::Binary(bytes))) => break bytes,
            Some(Ok(Message::Text(_))) => {
                return Err(SessionError::Protocol("text during handshake"))
            }
            Some(Ok(Message::Close(_))) | None => return Err(SessionError::Closed),
            Some(Err(error)) => return Err(SessionError::Io(error.to_string())),
            Some(Ok(_)) => {}
        }
    };
    let mut responder = Responder::new(static_private, &prologue(rv_id));
    // msg1 载荷目前不承载业务（设备身份在 auth.hello 里），读出即丢弃。
    responder.read_message_1(&msg1)?;
    let (msg2, transport) = responder.write_message_2(NOISE_MSG2_PAYLOAD)?;
    ws.send(Message::Binary(msg2))
        .await
        .map_err(|error| SessionError::Io(error.to_string()))?;
    Ok(transport)
}

/// 接受一个 `incoming`：拨 accept、等 ready（15 s）、Noise 握手（10 s）。
pub async fn accept(
    signer: &Signer,
    sid: &str,
    static_private: Key32,
) -> Result<NoiseChannel, SessionError> {
    let params = [(PARAM_RV_ID, signer.rv_id()), (PARAM_SID, sid)];
    let mut ws = signer
        .connect(PATH_RV_ACCEPT, &params, NOISE_MAX_MESSAGE)
        .await?;
    let ready = tokio::time::timeout(Duration::from_secs(READY_TIMEOUT_SECS), wait_ready(&mut ws));
    ready.await.map_err(|_| SessionError::Timeout)??;
    let shake = tokio::time::timeout(
        Duration::from_secs(HANDSHAKE_TIMEOUT_SECS),
        handshake(&mut ws, static_private, signer.rv_id()),
    );
    let transport = match shake.await {
        Ok(Ok(transport)) => transport,
        Ok(Err(error)) => {
            let _ = ws.close(None).await;
            return Err(error);
        }
        Err(_) => {
            let _ = ws.close(None).await;
            return Err(SessionError::Timeout);
        }
    };
    Ok(NoiseChannel {
        ws,
        transport,
        reassembler: Reassembler::default(),
    })
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
