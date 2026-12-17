//! 手机对话安全档的设备级命令：允许开关、清除审批公钥、确认公钥登记。
//!
//! 确认公钥登记（[`decide_safety_key`]）与允许开关（[`set_device_safety`]）两种宿主都编：图形版命令与
//! 终端桥 `mobile.safety_key.decide` / `mobile.devices.safety_set` 共用，scope 守卫由调用方取。
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

use super::super::devices::{CompanionFile, LedgerError};
use super::super::service::{companion_path, emit_devices_changed, SERVICE};
use super::super::thread_safety::{self, lock, KEY_GATE};
use super::{MOBILE_DEVICE_SAVE_FAILED, MOBILE_DEVICE_UNKNOWN};
use crate::commands::error::{CommandResult, SerializableError};
#[cfg(feature = "gui")]
use crate::commands::scope_guard::account_write_guard;
#[cfg(feature = "gui")]
use crate::state::{AccountScopeToken, AppState};

#[cfg(feature = "gui")]
const OP_SAFETY_KEY_DECIDE: &str = "mobile_safety_key_decide";

/// 本机用户对「手机登记安全档公钥」的决定。返回请求是否还在等（已超时为 false）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_safety_key_decide(
    state: State<'_, AppState>,
    request_id: String,
    allow: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_SAFETY_KEY_DECIDE).await?;
    Ok(decide_safety_key(&request_id, allow))
}

/// 对一次公钥登记的决定：请求还在等时生效、回 `true`；已了结 / 已超时回 `false`
/// （图形版确认框与终端谁先回谁生效）。
pub(crate) fn decide_safety_key(request_id: &str, allow: bool) -> bool {
    lock(&KEY_GATE).decide(request_id, allow)
}

/// 改账本里一台设备的安全档字段，并作废它未用的 nonce 与等确认的公钥登记。
async fn edit_safety(
    device_id: &str,
    edit: impl FnOnce(&mut CompanionFile) -> Result<(), LedgerError>,
) -> CommandResult<()> {
    {
        let _guard = SERVICE.ledger_lock.lock().await;
        let path = companion_path();
        let mut file = CompanionFile::load(&path);
        edit(&mut file)
            .map_err(|_| SerializableError::new(MOBILE_DEVICE_UNKNOWN, "Device is not paired"))?;
        file.save(&path)
            .map_err(|error| SerializableError::internal(MOBILE_DEVICE_SAVE_FAILED, error))?;
    }
    thread_safety::forget_device(device_id);
    emit_devices_changed();
    Ok(())
}

/// 「允许此手机调整安全档」开关（默认关）。关掉时一并清除公钥、作废 nonce（契约 §4.4）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_device_safety_set(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
    allowed: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope = account_write_guard(&state, &scope_token, "mobile_device_safety_set").await?;
    set_device_safety(&device_id, allowed).await
}

/// 「允许此手机调整安全档」开关落账本（调用方已取 scope 守卫）。
pub(crate) async fn set_device_safety(device_id: &str, allowed: bool) -> CommandResult<()> {
    edit_safety(device_id, |file| {
        file.set_safety_allowed(device_id, allowed)
    })
    .await?;
    tracing::info!(target: "mobile_safety", device_id = %device_id, allowed, "switch changed");
    Ok(())
}

/// 「清除审批密钥」：之后手机下一次 challenge 带新公钥重新登记。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_device_safety_key_clear(
    app: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope =
        account_write_guard(&state, &scope_token, "mobile_device_safety_key_clear").await?;
    edit_safety(&device_id, |file| file.clear_safety_key(&device_id)).await?;
    tracing::info!(target: "mobile_safety", device_id = %device_id, "approval key cleared");
    Ok(())
}
