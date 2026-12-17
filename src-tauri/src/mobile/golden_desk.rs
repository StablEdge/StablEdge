//! 金样回放的桌面侧替身。
//!
//! `server::serve` 读写宿主上下文里 `AppState` 的账本与钥匙串，单测进程里没有（方案 C 第 2 步前它要
//! `AppHandle`，Windows 上 `tauri::test::mock_builder` 又起不来），所以这里按 `server.rs` 的 pair / authenticate / run_session
//! 顺序重写编排，其余全部用真实实现：control 入场门槛（`host_once` / `decide`）、
//! `session::accept`（Noise 响应方）、[`Link`]、[`PairingTokens`]、[`auth::verify`]、
//! [`Origin::admits_with`]、[`phone_key`]、设备票据。设备账本 / 前端事件换成内存表。
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{mpsc, watch};

use super::auth;
use super::devices::{CompanionFile, MobileDevice};
use super::link::{Inbound, Link};
use super::origin::{phone_key, Origin};
use super::protocol::{types, Frame};
use super::relay::control::{ControlHandler, Incoming, RelayStatus};
use super::relay::dial::Signer;
use super::relay::fake_relay::{TEST_RV_ID, TEST_RV_KEY};
use super::relay::noise::{public_key, random_key, Key32};
use super::relay::register::Registration;
use super::relay::session;
use super::relay::sign::{b64u, device_ticket};
use super::service::now_secs;
use super::token::{IssuedToken, PairingTokens};

/// 与 `server.rs` 的 HANDSHAKE_TIMEOUT 同值。
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(10);
pub const CAUSE_REPLACED: &str = "replaced";
/// `pair.pending` / `pair.accepted` 里 `computer` 的测试值（真实值见 `service::accepted_computer`；指纹是 B1 §5 的 F）。
pub const TEST_COMPUTER_NAME: &str = "DESKTOP-GOLDEN";
pub const TEST_FINGERPRINT: &str = "UJ5X30C_aPqJDAPjEbAjKuwZwaf0y8kMxm_WgzzULgA";

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct Desk {
    pub noise_priv: Key32,
    tokens: Mutex<PairingTokens>,
    file: Mutex<CompanionFile>,
    secrets: Mutex<HashMap<String, String>>,
    decisions: tokio::sync::Mutex<mpsc::UnboundedReceiver<bool>>,
    /// sid → 该会话的出站队列（替代前端经 `MobileService::push` 下发的业务帧）。
    outboxes: Mutex<HashMap<String, mpsc::UnboundedSender<Frame>>>,
    /// device_id → (sid, 关闭信号)：同设备新会话顶掉旧会话。
    sessions: Mutex<HashMap<String, (String, watch::Sender<bool>)>>,
    /// sid → 在线阶段收到的帧类型（替代 `mobile:inbound` 事件）。
    inbound: Mutex<HashMap<String, Vec<String>>>,
    ended: mpsc::UnboundedSender<(String, String)>,
}

pub struct DeskHandles {
    pub desk: Arc<Desk>,
    /// 替本机用户点「允许 / 拒绝」。
    pub allow: mpsc::UnboundedSender<bool>,
    /// 会话结束：(sid, 原因)。
    pub ended: mpsc::UnboundedReceiver<(String, String)>,
}

impl Desk {
    pub fn start() -> DeskHandles {
        let (allow, decisions) = mpsc::unbounded_channel();
        let (ended_tx, ended) = mpsc::unbounded_channel();
        let desk = Arc::new(Self {
            noise_priv: random_key(),
            tokens: Mutex::default(),
            file: Mutex::default(),
            secrets: Mutex::default(),
            decisions: tokio::sync::Mutex::new(decisions),
            outboxes: Mutex::default(),
            sessions: Mutex::default(),
            inbound: Mutex::default(),
            ended: ended_tx,
        });
        DeskHandles { desk, allow, ended }
    }

    /// 面板出一张新码（刷新 / 配对成功后自动换码）。
    pub fn issue(&self) -> IssuedToken {
        lock(&self.tokens).issue(now_secs())
    }

    /// 面板出了短码：令牌前 16 字节也认。
    pub fn issue_short(&self) -> IssuedToken {
        lock(&self.tokens).issue_short(now_secs())
    }

    pub fn offered_exp(&self) -> Option<i64> {
        lock(&self.tokens).offered_exp(now_secs())
    }

    pub fn has_device(&self, device_id: &str) -> bool {
        lock(&self.file).device(device_id).is_some()
    }

    pub fn inbound(&self, sid: &str) -> Vec<String> {
        lock(&self.inbound).get(sid).cloned().unwrap_or_default()
    }

    /// 前端往某个会话推一帧。
    pub fn push(&self, sid: &str, frame: Frame) {
        let outbox = lock(&self.outboxes)
            .get(sid)
            .cloned()
            .expect("live session");
        outbox.send(frame).expect("session alive");
    }

    async fn serve(self: Arc<Self>, mut link: Link, origin: Origin, sid: String) {
        let (outbox, outbound) = mpsc::unbounded_channel();
        lock(&self.outboxes).insert(sid.clone(), outbox);
        let device = match link.next_frame().await {
            Some(first) if first.kind == types::PAIR_HELLO => {
                self.pair(&mut link, &first, &origin).await
            }
            Some(first) if first.kind == types::AUTH_HELLO => {
                self.authenticate(&mut link, &first, &origin).await
            }
            _ => None,
        };
        let cause = match device {
            Some(device_id) => self.online(&mut link, &device_id, &sid, outbound).await,
            None => "handshake".into(),
        };
        link.close().await;
        let _ = self.ended.send((sid, cause));
    }

    async fn pair(&self, link: &mut Link, hello: &Frame, origin: &Origin) -> Option<String> {
        let presented = hello.str_field("token").unwrap_or_default();
        let held = origin
            .allow_pair
            .then(|| lock(&self.tokens).hold(presented, now_secs()).ok())
            .flatten();
        let Some(generation) = held else {
            link.send(rejected("token_invalid")).await;
            return None;
        };
        let mut computer = serde_json::json!({ "app_id": "com.test", "name": TEST_COMPUTER_NAME });
        let pending = serde_json::json!({ "computer": &computer });
        link.send(Frame::new(types::PAIR_PENDING, pending)).await;
        let allowed = self.decisions.lock().await.recv().await.unwrap_or(false);
        lock(&self.tokens).release(generation, allowed);
        if !allowed {
            link.send(rejected("denied")).await;
            return None;
        }
        let now = now_secs();
        let device = MobileDevice {
            device_id: format!("dev_{}", auth::random_b64(12)),
            name: "iPhone".into(),
            model: String::new(),
            os: String::new(),
            paired_at: now,
            last_seen_at: now,
        };
        let secret = auth::random_b64(auth::SECRET_BYTES);
        {
            let mut file = lock(&self.file);
            file.add(device.clone()).ok()?;
            if let Some(key) = phone_key(link, hello) {
                file.phone_keys.insert(device.device_id.clone(), key);
            }
        }
        lock(&self.secrets).insert(device.device_id.clone(), secret.clone());
        let relay = serde_json::json!({
            "rv_id": TEST_RV_ID,
            "ticket": device_ticket(&TEST_RV_KEY, TEST_RV_ID, &device.device_id),
            "noise_key": b64u(public_key(&self.noise_priv).as_slice()),
        });
        computer["fingerprint"] = TEST_FINGERPRINT.into();
        let body = serde_json::json!({
            "device_id": device.device_id, "device_secret": secret, "device": device, "relay": relay,
            "computer": computer,
        });
        link.send(Frame::new(types::PAIR_ACCEPTED, body))
            .await
            .then_some(device.device_id)
    }

    async fn authenticate(
        &self,
        link: &mut Link,
        hello: &Frame,
        origin: &Origin,
    ) -> Option<String> {
        let device_id = hello.str_field("device_id").unwrap_or_default().to_owned();
        let admitted = origin.admits_with(&lock(&self.file), &device_id, link.phone_static());
        let secret = lock(&self.secrets).get(&device_id).cloned();
        let Some(secret) = secret.filter(|_| admitted) else {
            link.send(auth_failed("revoked")).await;
            return None;
        };
        let nonce = auth::random_b64(auth::NONCE_BYTES);
        let challenge = Frame::new(types::AUTH_CHALLENGE, serde_json::json!({ "nonce": nonce }));
        link.send(challenge).await;
        let response = tokio::time::timeout(RESPONSE_TIMEOUT, link.next_frame())
            .await
            .ok()??;
        let mac = response.str_field("mac").unwrap_or_default();
        let binding = link.binding(&origin.fingerprint);
        if response.kind != types::AUTH_RESPONSE || !auth::verify(&secret, &nonce, &binding, mac) {
            link.send(auth_failed("bad_mac")).await;
            return None;
        }
        let ok = Frame::new(
            types::AUTH_OK,
            serde_json::json!({ "device_id": device_id }),
        );
        link.send(ok).await.then_some(device_id)
    }

    async fn online(
        &self,
        link: &mut Link,
        device_id: &str,
        sid: &str,
        mut outbound: mpsc::UnboundedReceiver<Frame>,
    ) -> String {
        let (close, mut closing) = watch::channel(false);
        let previous = lock(&self.sessions).insert(device_id.to_owned(), (sid.to_owned(), close));
        if let Some((_, old)) = previous {
            let _ = old.send(true);
        }
        let cause = loop {
            tokio::select! {
                _ = closing.changed() => break CAUSE_REPLACED.to_owned(),
                Some(frame) = outbound.recv() => {
                    if !link.send(frame).await { break "send_failed".into(); }
                }
                incoming = link.recv() => match incoming {
                    Inbound::Closed(cause) => break cause,
                    Inbound::Frame(frame) => {
                        lock(&self.inbound).entry(sid.to_owned()).or_default().push(frame.kind.clone());
                        if frame.kind == types::PING {
                            link.send(Frame::new(types::PONG, serde_json::json!({}))).await;
                        }
                    }
                    Inbound::Keepalive | Inbound::Undecodable => {}
                },
            }
        };
        let mut sessions = lock(&self.sessions);
        if sessions
            .get(device_id)
            .is_some_and(|(owner, _)| owner == sid)
        {
            sessions.remove(device_id);
        }
        cause
    }
}

fn rejected(reason: &str) -> Frame {
    Frame::new(
        types::PAIR_REJECTED,
        serde_json::json!({ "reason": reason }),
    )
}

fn auth_failed(reason: &str) -> Frame {
    Frame::new(types::AUTH_FAILED, serde_json::json!({ "reason": reason }))
}

/// 控制循环的业务侧：入场门槛读替身的码与账本，accept 后跑真实 `session::accept`。
pub struct DeskHost(pub Arc<Desk>);

impl ControlHandler for DeskHost {
    fn current_pair_exp_secs(&self) -> Option<u64> {
        self.0.offered_exp().and_then(|exp| u64::try_from(exp).ok())
    }

    fn device_exists(&self, device_id: &str) -> bool {
        self.0.has_device(device_id)
    }

    fn banned(&self, _addr: &str) -> bool {
        false
    }

    fn accept(&self, signer: Arc<Signer>, incoming: Incoming) {
        let desk = self.0.clone();
        tokio::spawn(async move {
            let channel = session::accept(&signer, &incoming.sid, desk.noise_priv)
                .await
                .expect("accept");
            let origin = Origin::relay(&incoming);
            desk.serve(Link::Relay(Box::new(channel)), origin, incoming.sid)
                .await;
        });
    }

    fn on_registered(&self, _registration: &Registration) {}

    fn on_status(&self, _status: RelayStatus) {}
}
