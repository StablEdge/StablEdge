//! 宿主状态里原先要经手应用句柄的部分：账本 / 钥匙串入口、应用标识与电脑名、证书、局域网监听、
//! 会话里读写设备。方案 C 第 2 步起一律走宿主上下文，两种组合（图形版、纯终端宿主）都编。
use tokio::sync::watch;

use super::super::devices::{CompanionFile, MobileDevice};
use super::super::identity::Identity;
use super::super::listener_host::{ready, ListenError};
use super::super::vault::{KeyringVault, SecretBundle, SecretVault};
use super::{devices_changed, now_secs, scoped_vault, Listener, SERVICE};

// ── 账号作用域内的数据 ─────────────────────────────────────────

pub(in crate::mobile) fn companion_path() -> std::path::PathBuf {
    super::super::feature::ledger_path()
}

pub(in crate::mobile) fn vault() -> KeyringVault {
    scoped_vault()
}

/// 应用标识：与 tauri 配置的 `identifier` 同值（`host::constants` 的测试守着两者一致）。
pub(in crate::mobile) fn app_id() -> String {
    crate::host::constants::APP_IDENTIFIER.to_owned()
}

/// 取不到电脑名时的展示名（与 tauri 配置的 `productName` 同值）。
const FALLBACK_COMPUTER_NAME: &str = "StablEdge";

/// 电脑显示名，只作展示。
pub(in crate::mobile) fn computer_name() -> String {
    #[cfg(target_os = "macos")]
    {
        // macOS 的 HOSTNAME 通常是 `xxx.local` 或干脆没有，用户认得的是「电脑名称」。
        if let Ok(output) = crate::process::no_window::std_command("/usr/sbin/scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            let name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if output.status.success() && !name.is_empty() {
                return name;
            }
        }
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| FALLBACK_COMPUTER_NAME.into())
}

/// `pair.pending` / `pair.accepted` / `auth.ok` 里的 `computer`：只作展示，手机不校验 `app_id`。
/// 名字按形态加标签（Me 带「（StablEdge Me）」，团队版原样），见 `flavor_view::display_name`。
pub(in crate::mobile) fn computer_body() -> serde_json::Value {
    serde_json::json!({ "app_id": app_id(), "name": crate::mobile::flavor_view::display_name() })
}

/// `pair.accepted.computer`：再加完整证书指纹 F（43 字符），直连、中转都带。短码只带 F 的前 16 字节，
/// 手机靠它补全电脑 id；走中转时还用它核对码里的 `f`（手机回复 §1 第 3 点）。
pub(in crate::mobile) async fn accepted_computer() -> serde_json::Value {
    let mut body = computer_body();
    if let Some(listener) = SERVICE.listener.lock().await.as_ref() {
        body["fingerprint"] = listener.fingerprint.clone().into();
    }
    body
}

/// 设备增减、上下线：通知界面，并叫醒收件箱计数（新连接要推第一条 `inbox.changed`）
/// 和中转会合信息（新连接推一次 `relay.ticket`）。
pub(in crate::mobile) fn emit_devices_changed() {
    devices_changed();
    super::super::inbox_watch::kick();
    super::super::relay_ticket::kick();
}

/// 加载 / 生成证书；新生成的写回钥匙串。
pub(in crate::mobile) fn load_identity() -> Result<Identity, String> {
    let vault = vault();
    let mut bundle: SecretBundle = vault.load()?;
    let (identity, created) = Identity::ensure(&mut bundle, &computer_name())?;
    if created {
        vault.store(&bundle)?;
    }
    Ok(identity)
}

/// 确保监听器在跑，返回 (端口, 证书指纹)。「手机连接（Beta）」关着时一律不开端口；宿主还没
/// 就绪（`AppState` 未登记）时回 [`ListenError::Unavailable`]。中转控制连接与监听器同生同灭
/// （开关见 [`super::super::relay_host::allowed`]）。
pub(in crate::mobile) async fn ensure_listener() -> Result<(u16, String), ListenError> {
    if !ready() {
        return Err(ListenError::Unavailable);
    }
    let listening = listen().await.map_err(ListenError::Failed)?;
    super::super::relay_host::ensure_running().await;
    Ok(listening)
}

async fn listen() -> Result<(u16, String), String> {
    let mut slot = SERVICE.listener.lock().await;
    let path = companion_path();
    let mut file = CompanionFile::load(&path);
    if !super::super::feature::listen_allowed(&file) {
        return Err(super::super::feature::LISTEN_REFUSED_REASON.into());
    }
    if let Some(listener) = slot.as_ref() {
        return Ok((listener.port, listener.fingerprint.clone()));
    }
    let identity = load_identity()?;
    let config = identity.server_config()?;
    let socket = match file.port {
        Some(port) => match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
            Ok(socket) => socket,
            Err(error) => {
                tracing::warn!(%error, port, "mobile companion: saved port busy; picking a new one");
                tokio::net::TcpListener::bind(("0.0.0.0", 0))
                    .await
                    .map_err(|error| error.to_string())?
            }
        },
        None => tokio::net::TcpListener::bind(("0.0.0.0", 0))
            .await
            .map_err(|error| error.to_string())?,
    };
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    if file.port != Some(port) {
        file.port = Some(port);
        if let Err(error) = file.save(&path) {
            tracing::warn!(%error, "mobile companion: could not persist port");
        }
    }
    let (stop, stop_rx) = watch::channel(false);
    let fingerprint = identity.fingerprint.clone();
    super::super::server::spawn_accept_loop(
        socket,
        tokio_rustls::TlsAcceptor::from(config),
        fingerprint.clone(),
        stop_rx,
    );
    tracing::info!(port, "mobile companion listening");
    *slot = Some(Listener {
        port,
        fingerprint: fingerprint.clone(),
        stop,
    });
    Ok((port, fingerprint))
}

pub(in crate::mobile) async fn device_secret(device_id: &str) -> Option<(MobileDevice, String)> {
    let file = CompanionFile::load(&companion_path());
    let device = file.device(device_id)?.clone();
    let secret = vault().load().ok()?.devices.get(device_id)?.clone();
    Some((device, secret))
}

pub(in crate::mobile) async fn touch_device(device_id: &str) {
    let _guard = SERVICE.ledger_lock.lock().await;
    let path = companion_path();
    let mut file = CompanionFile::load(&path);
    file.touch(device_id, now_secs());
    let _ = file.save(&path);
}
