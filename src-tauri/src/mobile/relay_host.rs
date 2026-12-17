//! 中转模式的宿主侧接线：控制连接的启停、入场门槛、accept 会话交给 [`server::serve`]。
//!
//! 和局域网监听器同生同灭：`ensure_listener` 起、`stop_listener` 停（`service.rs`）。
//! 机密（rv_secret、Noise 静态私钥）只在 vault；这里内存里的副本只用于签票据，日志一律 mask。
use std::net::IpAddr;
use std::sync::{Arc, LazyLock, Mutex, Once};
use std::time::Duration;

use super::devices::CompanionFile;
use super::link::Link;
use super::origin::Origin;
use super::payload::RelayFields;
use super::relay::allowlist::{log_host, normalize_relay_url, relay_allowed};
use super::relay::backoff::Backoff;
use super::relay::codes::{MOBILE_RELAY_REVOKED, MOBILE_RELAY_VAULT_UNAVAILABLE};
use super::relay::constants::{DEFAULT_RELAY_URL, PAIR_TAG, QR_RELAY_WAIT_MS};
use super::relay::control::{ControlHandler, Incoming, RelayStatus};
use super::relay::dial::Signer;
use super::relay::noise::{public_key, Key32};
use super::relay::register::{http_client, Registration};
use super::relay::revoke::{run_isolated, Stale};
use super::relay::session;
use super::relay::sign::{b64u, decode_key, device_ticket, mask, ticket_mac};
use super::relay_secrets as secrets;
use super::relay_state;
use super::service::{companion_path, now_ms, now_secs, SERVICE};
use super::vault::RelaySecrets;
use super::{feature, server};

/// accept 通道建好后，手机第一帧（pair.hello / auth.hello）必须在这段时间内到。
const FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(10);

/// 当前在用的会合凭据（签设备票据、二维码 `j` 用）。
#[derive(Clone)]
struct Live {
    url: String,
    rv_id: String,
    key: Key32,
}

#[derive(Default)]
struct RelayHost {
    task: Option<crate::runtime::JoinHandle<()>>,
    live: Option<Live>,
    noise_pub: Option<Key32>,
}

static STATE: LazyLock<Mutex<RelayHost>> = LazyLock::new(Mutex::default);
/// 启动串行化：两处同时 `ensure_running` 不能各注册一个 rv。
static STARTING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(tokio::sync::Mutex::default);
/// 每次拿到新 rv（`live` 刚写上）时唤醒等待出码的一方。
static REGISTERED: LazyLock<tokio::sync::Notify> = LazyLock::new(tokio::sync::Notify::new);
/// 账本里升级前留下的自定义中转，每个进程只提示一次。
static CUSTOM_RELAY_IGNORED: Once = Once::new();

fn state() -> std::sync::MutexGuard<'static, RelayHost> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 中转是否该跑：Beta 总闸、「允许手机连接」开着且没单独关掉中转。
pub(super) fn allowed(file: &CompanionFile) -> bool {
    feature::listen_allowed(file) && file.enabled && !file.relay_disabled
}

/// 中转地址固定为规范化后的内置 [`DEFAULT_RELAY_URL`]。用户 11-09 定：不再支持自定义中转，
/// 账本里升级前存下的覆盖值一律忽略，只记一次 warn（只写 host）。
pub(super) fn relay_url(file: &CompanionFile) -> String {
    let custom = file.relay_url.as_deref().map(str::trim);
    if let Some(custom) =
        custom.filter(|url| !url.is_empty() && !relay_allowed(url, &[DEFAULT_RELAY_URL]))
    {
        CUSTOM_RELAY_IGNORED.call_once(|| {
            tracing::warn!(host = %log_host(custom), "mobile relay: custom relay address ignored");
        });
    }
    normalize_relay_url(DEFAULT_RELAY_URL)
        .unwrap_or_else(|| DEFAULT_RELAY_URL.trim_end_matches('/').to_owned())
}

/// `pair.accepted.body.relay`：中转在跑时下发 `{url, rv_id, ticket, noise_key}`（`noise_key` 即码里的 `k`）。
pub(super) fn accepted_body(device_id: &str) -> serde_json::Value {
    accepted_body_for(&state(), device_id)
}

fn accepted_body_for(host: &RelayHost, device_id: &str) -> serde_json::Value {
    host.live.as_ref().map_or(serde_json::Value::Null, |live| {
        serde_json::json!({
            "url": live.url, "rv_id": live.rv_id,
            "ticket": device_ticket(&live.key, &live.rv_id, device_id),
            "noise_key": host.noise_pub.map(|key| b64u(key.as_slice())),
        })
    })
}

/// 中转已注册、二维码能带 `r/i/j`。
pub(super) fn registered() -> bool {
    state().live.is_some()
}

/// 出码前给中转首次注册留一点时间：控制任务在跑、还没注册上时最多等 [`QR_RELAY_WAIT_MS`]。
/// 等不到就先出局域网码（不带 `r/i/j`），注册在后台继续；注册上后面板经 `mobile_relay_state` 换码。
pub(super) async fn wait_for_qr() -> bool {
    let running = state()
        .task
        .as_ref()
        .is_some_and(|task| !task.inner().is_finished());
    if !running {
        return registered();
    }
    wait_registered(Duration::from_millis(QR_RELAY_WAIT_MS)).await
}

async fn wait_registered(limit: Duration) -> bool {
    let notified = REGISTERED.notified();
    tokio::pin!(notified);
    // 先登记等待再查状态：两步之间注册上也不会漏掉唤醒。
    notified.as_mut().enable();
    if registered() {
        return true;
    }
    let _ = tokio::time::timeout(limit, notified).await;
    registered()
}

/// 写上新拿到的 rv 并唤醒 [`wait_registered`]。
fn set_live(url: &str, registration: &Registration) {
    state().live = live_of(url, registration);
    REGISTERED.notify_waiters();
}

/// 本张码的中转字段与桌面 Noise 公钥（`k`）。中转没注册上时只有 `k`。
pub(super) fn qr_fields(exp_secs: i64) -> (Option<RelayFields>, Option<String>) {
    let host = state();
    let relay = host.live.as_ref().map(|live| RelayFields {
        url: live.url.clone(),
        rv_id: live.rv_id.clone(),
        ticket_mac: ticket_mac(&live.key, &live.rv_id, PAIR_TAG, &exp_secs.to_string()),
    });
    (relay, host.noise_pub.map(|key| b64u(key.as_slice())))
}

pub(super) fn stop() {
    let mut host = state();
    if let Some(task) = host.task.take() {
        task.abort();
        tracing::info!("mobile relay stopped");
    }
    host.live = None;
    drop(host);
    relay_state::end();
}

/// 按开关起控制连接；已在跑就什么也不做。不在这里联网：首次注册交给控制任务（`control::run`
/// 在没有凭据时自己注册），出码路径用 [`wait_for_qr`] 有限地等它。
pub(super) async fn ensure_running() {
    let _starting = STARTING.lock().await;
    let file = CompanionFile::load(&companion_path());
    if !allowed(&file) {
        stop();
        return;
    }
    if state()
        .task
        .as_ref()
        .is_some_and(|task| !task.inner().is_finished())
    {
        return;
    }
    let url = relay_url(&file);
    let generation = relay_state::begin();
    let (noise_priv, saved) = match secrets::load().await {
        Ok(loaded) => loaded,
        Err(error) => {
            tracing::warn!(%error, "mobile relay: vault unavailable");
            relay_state::fail(generation, MOBILE_RELAY_VAULT_UNAVAILABLE);
            return;
        }
    };
    let (credentials, stale) = plan_credentials(saved, &url);
    // 读 vault 期间用户可能已关掉开关（stop 不等 STARTING）。
    if !allowed(&CompanionFile::load(&companion_path())) {
        stop();
        return;
    }
    let host = Arc::new(Host {
        url: url.clone(),
        noise_priv,
        generation,
    });
    {
        let mut host_state = state();
        host_state.noise_pub = Some(public_key(&noise_priv));
        host_state.live = credentials.as_ref().and_then(|r| live_of(&url, r));
    }
    let task = crate::runtime::spawn_background(async move {
        let mut backoff = Backoff::default();
        let code = run_isolated(http_client(), url, stale, credentials, host, &mut backoff).await;
        state().live = None;
        if code == MOBILE_RELAY_REVOKED {
            // 中转已吊销这个 rv：凭据作废，下次启动重新注册。
            secrets::forget(None).await;
        }
    });
    state().task = Some(task);
}

/// 凭据按 base URL 隔离：已存 rv 注册时的地址（`RelaySecrets.url`）等于当前 [`relay_url`] 才沿用；
/// 否则（升级前用过自定义中转，或升级后内置 `DEFAULT_RELAY_URL` 变了）交给控制任务
/// 「旧地址作废 → 清旧凭据 → 新地址注册」。
fn plan_credentials(
    saved: Option<RelaySecrets>,
    url: &str,
) -> (Option<Registration>, Option<Stale>) {
    match saved {
        Some(saved) if saved.url.trim_end_matches('/') == url => (Some(saved.registration), None),
        Some(saved) => (
            None,
            Some(Stale {
                base: saved.url,
                registration: saved.registration,
            }),
        ),
        None => (None, None),
    }
}

fn live_of(url: &str, registration: &Registration) -> Option<Live> {
    Some(Live {
        url: url.to_owned(),
        rv_id: registration.rv_id.clone(),
        key: decode_key(&registration.rv_secret)?,
    })
}

struct Host {
    url: String,
    noise_priv: Key32,
    /// 本轮启动的状态代号；被 stop 作废后这轮的上报不再进面板。
    generation: u64,
}

impl ControlHandler for Host {
    fn current_pair_exp_secs(&self) -> Option<u64> {
        let tokens = SERVICE.tokens.lock().unwrap_or_else(|e| e.into_inner());
        tokens
            .offered_exp(now_secs())
            .and_then(|exp| u64::try_from(exp).ok())
    }

    fn device_exists(&self, device_id: &str) -> bool {
        CompanionFile::load(&companion_path())
            .device(device_id)
            .is_some()
    }

    fn banned(&self, addr: &str) -> bool {
        addr.parse::<IpAddr>()
            .is_ok_and(|ip| SERVICE.banned(ip, now_ms()))
    }

    fn accept(&self, signer: Arc<Signer>, incoming: Incoming) {
        let noise_priv = self.noise_priv;
        crate::runtime::spawn_background(async move {
            let origin = Origin::relay(&incoming);
            let channel = match session::accept(&signer, &incoming.sid, noise_priv).await {
                Ok(channel) => channel,
                Err(error) => {
                    if error.counts_as_failure() {
                        origin.record_failure();
                    }
                    tracing::info!(sid = %mask(&incoming.sid), %error, "mobile relay accept failed");
                    return;
                }
            };
            let mut link = Link::Relay(Box::new(channel));
            let first = tokio::time::timeout(FIRST_FRAME_TIMEOUT, link.next_frame()).await;
            let Ok(Some(first)) = first else {
                origin.record_failure();
                link.close().await;
                return;
            };
            server::serve(link, first, origin).await;
        });
    }

    fn on_registered(&self, registration: &Registration) {
        set_live(&self.url, registration);
        secrets::persist(self.url.clone(), registration.clone());
    }

    fn on_retired(&self, retired: &Registration) {
        {
            let mut host = state();
            if host
                .live
                .as_ref()
                .is_some_and(|live| live.rv_id == retired.rv_id)
            {
                host.live = None;
            }
        }
        let rv_id = retired.rv_id.clone();
        crate::runtime::spawn_background(async move {
            secrets::forget(Some(&rv_id)).await;
        });
    }

    fn on_status(&self, status: RelayStatus) {
        relay_state::report(self.generation, status);
    }
}

#[cfg(test)]
#[path = "relay_host_tests.rs"]
mod tests;
