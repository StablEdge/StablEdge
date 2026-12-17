//! 手机随行的 Tauri 命令。
//!
//! 本文件管状态、配对、设备与总开关；窗口往手机推帧与回执在 [`frames`]，安全档设备命令在
//! [`safety`]，都经 `pub use` 保持 `mobile::commands::*` 的注册路径。
use serde::Serialize;
use specta::Type;
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

use super::devices::{CompanionFile, MobileDevice};
use super::feature::{self, ledger_path};
use super::listener_host::{ready, unavailable_error, ListenError};
pub use super::pairing::MobilePairingCode;
#[cfg(feature = "gui")]
use super::protocol::{types, Frame};
use super::service::{self, devices_changed, ensure_listener, CloseReason, SERVICE};
#[cfg(feature = "gui")]
use super::service::{companion_path, emit_devices_changed};
use super::thread_safety;
use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};

// `frames` 只有 tauri 命令，只在图形版里编；`safety` 的命令只在图形版里编，共用的两个函数两种宿主都编。
#[cfg(feature = "gui")]
mod frames;
mod safety;
// 只服务于图形版窗口的投影，纯终端由 headless 投影负责。
#[cfg(feature = "gui")]
mod bridge_input;
#[cfg(feature = "gui")]
pub use bridge_input::*;
#[cfg(feature = "gui")]
pub use frames::*;
#[cfg(feature = "gui")]
pub use safety::*;
pub(crate) use safety::{decide_safety_key, set_device_safety};

#[cfg(feature = "gui")]
const OP_DEVICE_RENAME: &str = "mobile_device_rename";
#[cfg(feature = "gui")]
const OP_DEVICE_REVOKE: &str = "mobile_device_revoke";
#[cfg(feature = "gui")]
const OP_SET_ENABLED: &str = "mobile_set_enabled";

pub(crate) const MOBILE_LISTEN_FAILED: &str = "MOBILE_LISTEN_FAILED";
pub(crate) const MOBILE_DEVICE_UNKNOWN: &str = "MOBILE_DEVICE_UNKNOWN";
pub(crate) use super::pairing::{MOBILE_NO_LAN_ADDRESS, MOBILE_QR_RENDER};
const MOBILE_DEVICE_SAVE_FAILED: &str = "MOBILE_DEVICE_SAVE_FAILED";
#[cfg(feature = "gui")]
const MOBILE_DEVICE_NAME_EMPTY: &str = "MOBILE_DEVICE_NAME_EMPTY";

#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileDeviceView {
    #[serde(flatten)]
    pub device: MobileDevice,
    pub online: bool,
    /// 本机是否允许这台手机调整对话安全档。
    pub safety_allowed: bool,
    /// 已登记的审批公钥指纹（大写 4 字符一组）；未登记为空。
    pub safety_key_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct MobileStatus {
    /// 设置页「手机连接（Beta）」总闸（默认关）；关着时前端不显示手机入口。
    pub beta_enabled: bool,
    pub enabled: bool,
    pub listening: bool,
    pub port: Option<u16>,
    pub fingerprint: Option<String>,
    pub devices: Vec<MobileDeviceView>,
}

/// 设备列表与在线状态（`mobile_status` 命令与终端桥 `tui_bridge::mobile` 共用）。不经手应用句柄。
pub(crate) async fn status_of() -> MobileStatus {
    let file = CompanionFile::load(&ledger_path());
    let online = SERVICE.online_ids();
    let listener = SERVICE.listener.lock().await;
    MobileStatus {
        beta_enabled: file.beta_enabled,
        enabled: file.enabled,
        listening: listener.is_some(),
        port: listener.as_ref().map(|l| l.port).or(file.port),
        fingerprint: listener.as_ref().map(|l| l.fingerprint.clone()),
        devices: file
            .devices
            .iter()
            .cloned()
            .map(|device| MobileDeviceView {
                online: online.contains(&device.device_id),
                safety_allowed: file.safety_allowed(&device.device_id),
                safety_key_fingerprint: file
                    .safety_key(&device.device_id)
                    .map(|key| key.fingerprint.clone()),
                device,
            })
            .collect(),
    }
}

/// 设备列表与在线状态。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_status(app: AppHandle) -> CommandResult<MobileStatus> {
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    Ok(status_of().await)
}

/// 生成一张新的配对二维码（旧码随之作废），必要时开始监听。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_pairing_start(app: AppHandle) -> CommandResult<MobilePairingCode> {
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    start_pairing().await
}

/// 出码的内部入口（命令与终端桥共用）：总闸检查、顺手打开「允许手机连接」、签码。
pub(crate) async fn start_pairing() -> CommandResult<MobilePairingCode> {
    // 宿主还没就绪就什么都不动，直接回 `MOBILE_LISTENER_UNAVAILABLE`。
    if !ready() {
        return Err(unavailable_error());
    }
    let path = ledger_path();
    let mut file = CompanionFile::load(&path);
    feature::require_enabled(&file)?;
    if !file.enabled {
        file.enabled = true;
        let _ = file.save(&path);
    }
    super::pairing::issue_code().await
}

/// 关掉二维码：令牌作废；没有已配对设备就连监听一起停。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_pairing_cancel(app: AppHandle) -> CommandResult<()> {
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    cancel_pairing().await;
    Ok(())
}

/// 关码的内部入口（命令与终端桥共用）。不经手应用句柄。
pub(crate) async fn cancel_pairing() {
    SERVICE
        .tokens
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .revoke();
    service::stop_if_idle().await;
}

/// 本机用户对配对请求的决定。请求已超时或已了结时返回 false。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_pair_decide(request_id: String, allow: bool) -> CommandResult<bool> {
    Ok(decide_pairing(&request_id, allow))
}

/// 配对确认的内部入口（命令与终端桥共用）：取走挂起的请求并送出决定。
/// 先到的一方取走后，后到的（另一个界面、或已超时）拿不到，返回 false。
pub(crate) fn decide_pairing(request_id: &str, allow: bool) -> bool {
    let sender = SERVICE
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(request_id);
    sender.is_some_and(|sender| sender.send(allow).is_ok())
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_device_rename(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
    name: String,
    scope_token: AccountScopeToken,
) -> CommandResult<MobileDevice> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope_guard = account_write_guard(&state, &scope_token, OP_DEVICE_RENAME).await?;
    let device = {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        let device = file
            .rename(&device_id, &name)
            .map_err(|error| match error {
                super::devices::LedgerError::EmptyName => {
                    SerializableError::new(MOBILE_DEVICE_NAME_EMPTY, "Device name is empty")
                }
                _ => SerializableError::new(MOBILE_DEVICE_UNKNOWN, "Device is not paired"),
            })?;
        file.save(&path)
            .map_err(|error| SerializableError::internal(MOBILE_DEVICE_SAVE_FAILED, error))?;
        device
    };
    SERVICE.push(
        Some(&device_id),
        &Frame::new(
            types::DEVICE_UPDATED,
            serde_json::json!({ "device": device }),
        ),
    );
    emit_devices_changed();
    Ok(device)
}

/// 吊销：删账本与密钥，在线连接立即断开。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_device_revoke(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    let _scope_guard = account_write_guard(&state, &scope_token, OP_DEVICE_REVOKE).await?;
    revoke(&device_id).await
}

/// 吊销的内部入口（命令与终端桥共用；调用方自己持 scope 守卫）。
pub(crate) async fn revoke(device_id: &str) -> CommandResult<()> {
    let revoked = service::revoke_device(device_id).await;
    // 吊销后它没用掉的 nonce、等确认的公钥登记一并作废（手机安全档契约 §4.4）。
    thread_safety::forget_device(device_id);
    revoked.map_err(|error| match error.as_str() {
        "unknown" => SerializableError::new(MOBILE_DEVICE_UNKNOWN, "Device is not paired"),
        _ => SerializableError::internal(MOBILE_DEVICE_SAVE_FAILED, error),
    })
}

/// 总开关：关掉即停止监听并断开所有手机；打开且有已配对设备时恢复监听。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_set_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<MobileStatus> {
    let _ = app; // 1c：命令签名不动，app 不再使用，第 2 步删
    let _scope_guard = account_write_guard(&state, &scope_token, OP_SET_ENABLED).await?;
    set_enabled(enabled).await
}

/// 总开关的内部入口（命令与终端桥共用；调用方自己持 scope 守卫）。打开在宿主还没就绪时
/// 什么都不动，回 `MOBILE_LISTENER_UNAVAILABLE`。
pub(crate) async fn set_enabled(enabled: bool) -> CommandResult<MobileStatus> {
    if enabled && !ready() {
        return Err(unavailable_error());
    }
    let path = ledger_path();
    let mut file = CompanionFile::load(&path);
    if enabled {
        feature::require_enabled(&file)?;
    }
    file.enabled = enabled;
    file.save(&path)
        .map_err(|error| SerializableError::internal(MOBILE_DEVICE_SAVE_FAILED, error))?;
    if enabled {
        if !file.devices.is_empty() {
            ensure_listener()
                .await
                .map_err(ListenError::into_command_error)?;
        }
    } else {
        SERVICE
            .tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .revoke();
        SERVICE.close_all(CloseReason::Disabled);
        service::stop_listener().await;
    }
    devices_changed();
    Ok(status_of().await)
}

// 推送命令（.p8 导入 / 测试 / 离线通知）在 `push_commands.rs`。

#[cfg(test)]
#[path = "decide_tests.rs"]
mod decide_tests;
