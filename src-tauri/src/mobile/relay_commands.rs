//! 中转相关的 Tauri 命令（薄入口）；业务在 [`super::relay_settings`]（地址）与
//! [`super::relay_switch`]（开关、现状，终端桥也用）。
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

use super::events::MobileRelayStatePayload;
use super::relay::codes::{MOBILE_RELAY_URL_FIXED, MOBILE_RELAY_URL_SAVE_FAILED};
use super::relay_settings::{self, MobileRelayUrl, RelayUrlError};
use super::relay_switch;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};

const OP_RELAY_URL_SET: &str = "mobile_relay_url_set";
const OP_RELAY_SET_ENABLED: &str = "mobile_relay_set_enabled";

/// 当前生效的中转地址（含是否为内置默认）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_relay_url_get(app: AppHandle) -> CommandResult<MobileRelayUrl> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    Ok(relay_switch::current())
}

/// 中转状态快照（`mobile_relay_state` 事件的冷启动补读，docs/events.md §5.3）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_relay_state_get() -> CommandResult<MobileRelayStatePayload> {
    Ok(relay_switch::state())
}

/// 设置中转地址：只收 https、去掉末尾 `/`；`url` 为空恢复默认。
/// 地址变化时先在旧中转作废旧 rv 再在新中转注册（已配对手机下次连上会拿到新票据）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_relay_url_set(
    app: AppHandle,
    state: State<'_, AppState>,
    url: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<MobileRelayUrl> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope_guard = account_write_guard(&state, &scope_token, OP_RELAY_URL_SET).await?;
    // 用户 11-09 定：不再支持自定义中转。非空 `url` 一律拒收，空值只清掉升级前的覆盖值。
    relay_settings::set(url.as_deref())
        .await
        .map_err(|error| match error {
            RelayUrlError::Fixed => SerializableError::new(
                MOBILE_RELAY_URL_FIXED,
                "Custom relay addresses are not supported",
            ),
            RelayUrlError::Save => SerializableError::new(
                MOBILE_RELAY_URL_SAVE_FAILED,
                "Could not save the relay address",
            ),
        })
}

/// 单独开关中转（默认开）。关闭只断开控制连接、不作废 rv，重新打开手机不用重新配对。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_relay_set_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<MobileRelayUrl> {
    let _ = app; // 方案 C 第 2 步：命令签名不动，app 不再使用
    let _scope_guard = account_write_guard(&state, &scope_token, OP_RELAY_SET_ENABLED).await?;
    relay_switch::set_enabled(enabled).await
}
