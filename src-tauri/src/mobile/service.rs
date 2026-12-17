//! 手机随行的宿主状态：令牌、在线会话、待确认的配对、监听器。
//!
//! 进程内只有一份（[`SERVICE`]），与 `channel::background_wake` 的观察者表同一种做法：
//! 它不属于某个账号的数据，而是"这台电脑此刻在监听什么、谁在线"这类进程级事实。账号相关的
//! 部分（设备账本、钥匙串）每次按当前账号作用域现读。
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::Message;

use super::devices::CompanionFile;
use super::protocol::Frame;
use super::token::PairingTokens;
use super::vault::{KeyringVault, SecretVault};
use crate::ipc::constants::events;

/// 握手失败计数窗口与上限（§4.2）：每个地址每分钟最多 10 次，超出封 5 分钟。
const FAILURE_WINDOW_MS: i64 = 60_000;
const FAILURE_LIMIT: u32 = 10;
const BAN_MS: i64 = 5 * 60_000;

/// 在线会话被关的原因；`Revoked` 会先给手机发一帧 `session.revoked`。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CloseReason {
    Revoked,
    Replaced,
    Disabled,
}

pub(super) struct Session {
    pub conn_id: u64,
    pub tx: mpsc::UnboundedSender<Message>,
    pub close: watch::Sender<Option<CloseReason>>,
}

pub(super) struct Listener {
    pub port: u16,
    pub fingerprint: String,
    pub stop: watch::Sender<bool>,
}

#[derive(Default)]
struct Failures {
    by_ip: HashMap<IpAddr, (u32, i64, i64)>, // (次数, 窗口起点, 封禁到)
}

pub(super) struct MobileService {
    pub tokens: Mutex<PairingTokens>,
    pub pending: Mutex<HashMap<String, oneshot::Sender<bool>>>,
    pub sessions: Mutex<HashMap<String, Session>>,
    pub listener: tokio::sync::Mutex<Option<Listener>>,
    failures: Mutex<Failures>,
    next_conn: AtomicU64,
    /// 设备账本与钥匙串的读改写串行化：两台手机同时配对不能互相覆盖。
    pub ledger_lock: tokio::sync::Mutex<()>,
}

pub(super) static SERVICE: LazyLock<MobileService> = LazyLock::new(|| MobileService {
    tokens: Mutex::new(PairingTokens::default()),
    pending: Mutex::new(HashMap::new()),
    sessions: Mutex::new(HashMap::new()),
    listener: tokio::sync::Mutex::new(None),
    failures: Mutex::new(Failures::default()),
    next_conn: AtomicU64::new(1),
    ledger_lock: tokio::sync::Mutex::new(()),
});

pub(super) fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl MobileService {
    pub fn next_conn_id(&self) -> u64 {
        self.next_conn.fetch_add(1, Ordering::Relaxed)
    }

    pub fn banned(&self, ip: IpAddr, now: i64) -> bool {
        let failures = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        failures
            .by_ip
            .get(&ip)
            .is_some_and(|(_, _, until)| *until > now)
    }

    pub fn record_failure(&self, ip: IpAddr, now: i64) {
        let mut failures = self.failures.lock().unwrap_or_else(|e| e.into_inner());
        let entry = failures.by_ip.entry(ip).or_insert((0, now, 0));
        if now - entry.1 > FAILURE_WINDOW_MS {
            *entry = (0, now, entry.2);
        }
        entry.0 += 1;
        if entry.0 >= FAILURE_LIMIT {
            entry.2 = now + BAN_MS;
            tracing::warn!(%ip, "mobile companion: too many failed handshakes; address banned");
        }
        // 账本有界：只留仍在窗口或封禁期内的地址。
        failures
            .by_ip
            .retain(|_, (_, start, until)| now - *start <= FAILURE_WINDOW_MS || *until > now);
    }

    pub fn online_ids(&self) -> Vec<String> {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        sessions.keys().cloned().collect()
    }

    /// 在线设备与各自这条连接的编号（重连换编号）。
    pub fn online_conns(&self) -> Vec<(String, u64)> {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        sessions
            .iter()
            .map(|(id, session)| (id.clone(), session.conn_id))
            .collect()
    }

    /// 发给一台或全部在线设备，返回送出的份数。
    pub fn push(&self, device_id: Option<&str>, frame: &Frame) -> usize {
        let stamped = super::frame_cursor::observe(frame);
        let frame = stamped.as_ref().unwrap_or(frame);
        let text = frame.encode();
        let bytes = text.len();
        if bytes > super::protocol::MAX_OUTBOUND_FRAME_BYTES {
            tracing::warn!(kind = %frame.kind, bytes, "mobile companion frame too large, dropped");
            // 回执不能静默丢：手机会干等到超时。改回一条 `frame_too_large` 失败回执。
            return frame
                .too_large_ack()
                .map_or(0, |fallback| self.push(device_id, &fallback));
        }
        tracing::debug!(kind = %frame.kind, bytes, "mobile companion frame pushed");
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        sessions
            .iter()
            .filter(|(id, _)| device_id.is_none_or(|target| target == id.as_str()))
            .filter(|(_, session)| session.tx.send(Message::Text(text.clone())).is_ok())
            .count()
    }

    pub fn close_session(&self, device_id: &str, reason: CloseReason) {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = sessions.get(device_id) {
            let _ = session.close.send(Some(reason));
        }
    }

    pub fn close_all(&self, reason: CloseReason) {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        for session in sessions.values() {
            let _ = session.close.send(Some(reason));
        }
    }
}

// 账本 / 钥匙串入口、证书、局域网监听等在 `service/app_bound.rs`；方案 C 第 2 步起两种组合都编。
mod app_bound;
pub(super) use app_bound::{
    accepted_computer, app_id, companion_path, computer_body, computer_name, device_secret,
    emit_devices_changed, ensure_listener, touch_device, vault,
};

pub(super) fn scoped_vault() -> KeyringVault {
    let state = crate::host::app_state();
    KeyringVault::for_scope(state.keyring.clone(), &state.account_scope_snapshot())
}

pub(super) fn devices_changed() {
    if let Err(error) = crate::host::emit(events::MOBILE_DEVICES_CHANGED, ()) {
        tracing::debug!(%error, "mobile devices changed event not delivered");
    }
}

pub(super) async fn stop_listener() {
    super::relay_host::stop();
    if let Some(listener) = SERVICE.listener.lock().await.take() {
        let _ = listener.stop.send(true);
        tracing::info!("mobile companion listener stopped");
    }
}

/// 没有已配对设备、也没在显示二维码时，不必开着端口。
pub(super) async fn stop_if_idle() {
    let file = CompanionFile::load(&super::feature::ledger_path());
    let pairing = SERVICE
        .tokens
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .active(now_secs())
        .is_some();
    if file.devices.is_empty() && !pairing {
        stop_listener().await;
    }
}

/// 吊销：删账本、删密钥、断在线连接——三件事在这一次调用里全部完成（§4.4）。不经手句柄。
pub(super) async fn revoke_device(device_id: &str) -> Result<(), String> {
    let push_handle = {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = super::feature::ledger_path();
        let mut file = CompanionFile::load(&path);
        let vault = scoped_vault();
        let mut bundle = vault.load()?;
        let push_handle = super::push_revoke::detach(&file, &mut bundle, device_id);
        let known = file.remove(device_id).is_ok();
        let had_secret = bundle.devices.remove(device_id).is_some();
        if !known && !had_secret {
            return Err("unknown".into());
        }
        vault.store(&bundle)?;
        file.save(&path).map_err(|error| error.to_string())?;
        push_handle
    };
    super::push_revoke::revoke_on_unpair(push_handle);
    SERVICE.close_session(device_id, CloseReason::Revoked);
    devices_changed();
    stop_if_idle().await;
    Ok(())
}
