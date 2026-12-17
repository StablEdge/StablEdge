//! 中转控制连接（relay-service.md §4.2–4.2.1、§4.7）：常驻 `/v1/rv/host`，处理 `incoming` /
//! `revoked`，按关闭码与 HTTP 状态决定重连、重新注册还是停止。
//!
//! 业务侧（当前配对码、设备账本、防爆破表、会话派发、凭据落库）经 [`ControlHandler`] 注入，
//! 这里只管协议与重连节奏，便于不联网单测。
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::Message;

use super::backoff::{random_unit, restart_delay, Backoff};
use super::codes::{
    MOBILE_RELAY_BANNED, MOBILE_RELAY_REVOKED, MOBILE_RELAY_UNREACHABLE, MOBILE_RELAY_URL_INVALID,
};
use super::constants::{
    CONTROL_IDLE_SECS, CONTROL_MAX_MESSAGE, CONTROL_PING_SECS, CONTROL_PING_TEXT,
    DEVICE_TAG_PREFIX, HTTP_FORBIDDEN, MSG_INCOMING, MSG_REJECT, MSG_REVOKED, MS_PER_SEC, PAIR_TAG,
    PARAM_RV_ID, PATH_RV_HOST, STABLE_CONNECTION_SECS,
};
pub use super::control_exit::{exit_for_close, exit_for_dial, ControlExit};
use super::dial::{Endpoint, Signer};
use super::register::{register, RegisterError, Registration};
use super::revoke::retire;
use super::sign::mask;

/// `incoming.tag`：配对码（`pair`）或已配对设备（`d:<device_id>`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IncomingTag {
    Pair,
    Device(String),
}

impl IncomingTag {
    pub fn parse(tag: &str) -> Option<Self> {
        if tag == PAIR_TAG {
            return Some(Self::Pair);
        }
        let id = tag.strip_prefix(DEVICE_TAG_PREFIX)?;
        (!id.is_empty()).then(|| Self::Device(id.to_owned()))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Incoming {
    pub sid: String,
    pub tag: IncomingTag,
    /// 手机真实来源 IP（中转取自 X-Forwarded-For），防爆破表按它计数。
    pub addr: String,
}

#[derive(Deserialize)]
struct ControlMessage {
    t: String,
    #[serde(default)]
    sid: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    addr: Option<String>,
    /// 票据 exp，单位**毫秒**（= 票据秒值 × 1000）；d: 会话固定 0。
    #[serde(default)]
    exp: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Accept,
    Reject,
}

/// 入场门槛的输入：`current_pair_exp_secs` 是桌面当前有效配对码的 exp（秒），没有码时为 None。
#[derive(Debug, Clone, Copy)]
pub struct Gate {
    pub incoming_exp_ms: Option<u64>,
    pub current_pair_exp_secs: Option<u64>,
    pub device_exists: bool,
    pub banned: bool,
}

/// §4.2：被封禁的 addr、不存在的设备、不是**当前这张码**的 pair 一律 reject，不拨 accept。
///
/// 中转撤销不了 pair 票据，同 tag 只留一个会话；旧码反复 join 会挤掉正在进行的配对，
/// 所以按 exp 识别码（每张码 exp 唯一），在 accept 前就拒掉。一次性 token 仍在 pair.hello 校验。
pub fn decide(tag: &IncomingTag, gate: Gate) -> Verdict {
    let admitted = !gate.banned
        && match tag {
            IncomingTag::Pair => matches!(
                (gate.current_pair_exp_secs.and_then(|secs| secs.checked_mul(MS_PER_SEC)), gate.incoming_exp_ms),
                (Some(expected), Some(got)) if expected == got
            ),
            IncomingTag::Device(_) => gate.device_exists,
        };
    if admitted {
        Verdict::Accept
    } else {
        Verdict::Reject
    }
}

/// 控制连接对外可见的状态（`relay_state::from_status` 映射为 `mobile_relay_state` 事件）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayStatus {
    Online,
    Retrying { code: &'static str },
    Stopped { code: &'static str },
}

pub trait ControlHandler: Send + Sync + 'static {
    /// 当前展示中、未用掉的配对码 exp（秒）；没有有效码返回 None。
    fn current_pair_exp_secs(&self) -> Option<u64>;
    fn device_exists(&self, device_id: &str) -> bool;
    fn banned(&self, addr: &str) -> bool;
    /// 已通过 [`decide`]：在这里另起任务拨 accept 并跑会话，不得阻塞控制循环。
    fn accept(&self, signer: Arc<Signer>, incoming: Incoming);
    /// 新注册的 rv 凭据：落 vault（失败也继续用内存里的这份）。
    fn on_registered(&self, registration: &Registration);
    /// 旧 rv 已作废（或确定作废不了）：可以删本地旧凭据了。
    fn on_retired(&self, _retired: &Registration) {}
    fn on_status(&self, status: RelayStatus);
}

/// 处理一条控制文本：返回要回给中转的文本（reject），或结束本次连接。
pub(crate) fn on_text(
    text: &str,
    signer: &Arc<Signer>,
    handler: &dyn ControlHandler,
) -> Result<Option<String>, ControlExit> {
    let Ok(message) = serde_json::from_str::<ControlMessage>(text) else {
        return Ok(None);
    };
    match message.t.as_str() {
        MSG_REVOKED => Err(ControlExit::Stop(MOBILE_RELAY_REVOKED)),
        MSG_INCOMING => {
            let (Some(sid), Some(tag)) = (message.sid, message.tag) else {
                return Ok(None);
            };
            let Some(tag) = IncomingTag::parse(&tag) else {
                return Ok(Some(reject_text(&sid)));
            };
            let addr = message.addr.unwrap_or_default();
            let gate = Gate {
                incoming_exp_ms: message.exp,
                current_pair_exp_secs: match tag {
                    IncomingTag::Pair => handler.current_pair_exp_secs(),
                    IncomingTag::Device(_) => None,
                },
                device_exists: match &tag {
                    IncomingTag::Device(id) => handler.device_exists(id),
                    IncomingTag::Pair => false,
                },
                banned: handler.banned(&addr),
            };
            let verdict = decide(&tag, gate);
            tracing::info!(sid = %mask(&sid), ?verdict, "mobile relay incoming");
            if verdict == Verdict::Reject {
                return Ok(Some(reject_text(&sid)));
            }
            handler.accept(signer.clone(), Incoming { sid, tag, addr });
            Ok(None)
        }
        _ => Ok(None),
    }
}

fn reject_text(sid: &str) -> String {
    serde_json::json!({ "t": MSG_REJECT, "sid": sid }).to_string()
}

/// 一次控制连接生命周期；第二个返回值表示连上后撑过了 [`STABLE_CONNECTION_SECS`]。
pub(crate) async fn host_once(
    signer: &Arc<Signer>,
    handler: &dyn ControlHandler,
) -> (ControlExit, bool) {
    let params = [(PARAM_RV_ID, signer.rv_id())];
    let mut ws = match signer
        .connect(PATH_RV_HOST, &params, CONTROL_MAX_MESSAGE)
        .await
    {
        Ok(ws) => ws,
        Err(error) => return (exit_for_dial(&error, signer.bad_signature_streak()), false),
    };
    handler.on_status(RelayStatus::Online);
    let connected_at = Instant::now();
    let ping_period = Duration::from_secs(CONTROL_PING_SECS);
    let idle = Duration::from_secs(CONTROL_IDLE_SECS);
    let mut ping = tokio::time::interval_at(connected_at + ping_period, ping_period);
    let mut deadline = connected_at + idle;
    let exit = loop {
        tokio::select! {
            _ = ping.tick() => {
                if ws.send(Message::Text(CONTROL_PING_TEXT.into())).await.is_err() {
                    break ControlExit::Backoff;
                }
            }
            _ = tokio::time::sleep_until(deadline) => break ControlExit::Backoff,
            next = ws.next() => {
                let Some(Ok(message)) = next else { break ControlExit::Backoff };
                deadline = Instant::now() + idle;
                match message {
                    Message::Text(text) => match on_text(&text, signer, handler) {
                        Ok(Some(reply)) => {
                            if ws.send(Message::Text(reply)).await.is_err() {
                                break ControlExit::Backoff;
                            }
                        }
                        Ok(None) => {}
                        Err(exit) => break exit,
                    },
                    Message::Close(frame) => {
                        break exit_for_close(frame.map(|f| u16::from(f.code)));
                    }
                    _ => {}
                }
            }
        }
    };
    let _ = ws.close(None).await;
    let stable = connected_at.elapsed() >= Duration::from_secs(STABLE_CONNECTION_SECS);
    (exit, stable)
}

/// 常驻控制循环；只在停止条件下返回停止原因（错误码）。关闭中转时由调用方 abort 任务。
pub async fn run(
    client: reqwest::Client,
    base: String,
    mut credentials: Option<Registration>,
    handler: Arc<dyn ControlHandler>,
) -> &'static str {
    if Endpoint::parse(base.trim_end_matches('/')).is_none() {
        return stop(&*handler, MOBILE_RELAY_URL_INVALID);
    }
    let mut backoff = Backoff::default();
    loop {
        let registration = match credentials.take() {
            Some(existing) => existing,
            None => match register(&client, &base).await {
                Ok(fresh) => {
                    handler.on_registered(&fresh);
                    fresh
                }
                Err(RegisterError::BadUrl) => return stop(&*handler, MOBILE_RELAY_URL_INVALID),
                Err(RegisterError::Http(HTTP_FORBIDDEN)) => {
                    return stop(&*handler, MOBILE_RELAY_BANNED)
                }
                Err(error) => {
                    tracing::warn!(%error, "mobile relay register failed");
                    handler.on_status(RelayStatus::Retrying { code: error.code() });
                    tokio::time::sleep(backoff.next_delay(random_unit())).await;
                    continue;
                }
            },
        };
        // 地址已校验过，Signer 建不起来只能是存量 secret 损坏：按 rv_gone 重新注册。
        let Some(signer) = Signer::new(&base, &registration.rv_id, &registration.rv_secret) else {
            continue;
        };
        let signer = Arc::new(signer);
        loop {
            let (exit, stable) = host_once(&signer, &*handler).await;
            if stable {
                backoff.reset();
            }
            match exit {
                ControlExit::Backoff => {
                    handler.on_status(RelayStatus::Retrying {
                        code: MOBILE_RELAY_UNREACHABLE,
                    });
                    tokio::time::sleep(backoff.next_delay(random_unit())).await;
                }
                ControlExit::Immediate => backoff.reset(),
                ControlExit::Restart => {
                    backoff.reset();
                    tokio::time::sleep(restart_delay(random_unit())).await;
                }
                ControlExit::ReRegister => {
                    retire(&client, &base, &registration, &*handler, &mut backoff).await;
                    break;
                }
                ControlExit::Stop(code) => return stop(&*handler, code),
            }
        }
    }
}

fn stop(handler: &dyn ControlHandler, code: &'static str) -> &'static str {
    tracing::warn!(code, "mobile relay control stopped");
    handler.on_status(RelayStatus::Stopped { code });
    code
}

#[cfg(test)]
#[path = "control_tests.rs"]
mod tests;
