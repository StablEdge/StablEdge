//! 本地模型核心的 Tauri 命令（总对齐稿 v0.3 §4.4「D3b 命令设计」；组件化后见对齐稿 v0.1 §9.2）。
//!
//! 两个形态都注册、生成的绑定一致；没有本地核心的形态里，状态查询返回
//! [`CoreStatus::Unavailable`]，其余命令一律返回 `ME_CORE_UNAVAILABLE`。
//! 除状态查询外都只许应用界面调用（`plugin/window/guard.rs` 的 `SURFACE_ONLY_COMMANDS`），
//! 插件窗口和网页 WebView 调不到，信任确认的「两道确认」由界面卡片把住。
//! Me 的业务实现在 [`super::ops`]，终端桥（`tui_bridge/me_core.rs`）也调它。

use tauri::State;

use super::status;
use super::types::{CoreStatus, MeCoreConfigRequest, MeCoreConfigResponse, MeKeyOrigins};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};

const OP_RESTART: &str = "me_core_restart";
const OP_KEY_SET: &str = "me_core_key_set";
const OP_KEY_DELETE: &str = "me_core_key_delete";
const OP_CONFIG_REQUEST: &str = "me_core_config_request";
const OP_ORIGINS_LIST: &str = "me_key_origins_list";
const OP_ORIGINS_TRUST: &str = "me_key_origins_trust";
const OP_ORIGINS_UNTRUST: &str = "me_key_origins_untrust";

/// 当前运行状态；状态变化另有 `me_core_status_changed` 事件。
#[tauri::command]
#[specta::specta]
pub async fn me_core_status() -> CommandResult<CoreStatus> {
    Ok(status::current())
}

/// 界面「重试」：让 sidecar 里的组件重新初始化（`me.core.reinit`），不重启 sidecar。返回调用后的状态。
#[tauri::command]
#[specta::specta]
pub async fn me_core_restart(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<CoreStatus> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_RESTART).await?;
    imp::restart().await
}

/// 保存或更换一把模型 Key（只写钥匙串）。返回值沿用「是否已用上」，恒为 `true`。
#[tauri::command]
#[specta::specta]
pub async fn me_core_key_set(
    state: State<'_, AppState>,
    provider: String,
    slot: String,
    secret: String,
    scope_token: AccountScopeToken,
) -> CommandResult<bool> {
    let secret = zeroize::Zeroizing::new(secret);
    let _scope_guard = account_write_guard(&state, &scope_token, OP_KEY_SET).await?;
    imp::key_set(&state, &provider, &slot, secret).await
}

/// 删除一把模型 Key，连同它的来源信任地址。
#[tauri::command]
#[specta::specta]
pub async fn me_core_key_delete(
    state: State<'_, AppState>,
    provider: String,
    slot: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_KEY_DELETE).await?;
    imp::key_delete(&state, &provider, &slot)
}

/// 宿主代调组件的配置接口（管道方法 `me.config.request`）；路径必须命中宿主白名单。
#[tauri::command]
#[specta::specta]
pub async fn me_core_config_request(
    state: State<'_, AppState>,
    request: MeCoreConfigRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<MeCoreConfigResponse> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_CONFIG_REQUEST).await?;
    imp::config_request(&state, &request).await
}

/// 宿主保管的 Key 来源信任表：全部 Key 的信任地址。
#[tauri::command]
#[specta::specta]
pub async fn me_key_origins_list(
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<MeKeyOrigins>> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_ORIGINS_LIST).await?;
    imp::origins_list(&state)
}

/// 允许这把 Key 发往这些地址（1～20 个，幂等），返回它现在的全部信任地址。
#[tauri::command]
#[specta::specta]
pub async fn me_key_origins_trust(
    state: State<'_, AppState>,
    key_ref: String,
    origins: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<String>> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_ORIGINS_TRUST).await?;
    imp::origins_trust(&state, &key_ref, &origins)
}

/// 撤销这把 Key 的这些地址，返回剩下的。
#[tauri::command]
#[specta::specta]
pub async fn me_key_origins_untrust(
    state: State<'_, AppState>,
    key_ref: String,
    origins: Vec<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<Vec<String>> {
    let _scope_guard = account_write_guard(&state, &scope_token, OP_ORIGINS_UNTRUST).await?;
    imp::origins_untrust(&state, &key_ref, &origins)
}

// Me 的实现和终端桥共用一份（`ops.rs`）。
#[cfg(feature = "me")]
use super::ops as imp;

#[cfg(not(feature = "me"))]
mod imp {
    use super::super::types::ERR_UNAVAILABLE;
    use super::*;
    use crate::commands::error::SerializableError;

    fn unavailable<T>() -> CommandResult<T> {
        Err(SerializableError::new(
            ERR_UNAVAILABLE,
            "this edition has no local model core",
        ))
    }

    pub(super) async fn restart() -> CommandResult<CoreStatus> {
        unavailable()
    }

    pub(super) async fn key_set(
        _state: &AppState,
        _provider: &str,
        _slot: &str,
        _secret: zeroize::Zeroizing<String>,
    ) -> CommandResult<bool> {
        unavailable()
    }

    pub(super) fn key_delete(_state: &AppState, _provider: &str, _slot: &str) -> CommandResult<()> {
        unavailable()
    }

    pub(super) async fn config_request(
        _state: &AppState,
        _request: &MeCoreConfigRequest,
    ) -> CommandResult<MeCoreConfigResponse> {
        unavailable()
    }

    pub(super) fn origins_list(_state: &AppState) -> CommandResult<Vec<MeKeyOrigins>> {
        unavailable()
    }

    pub(super) fn origins_trust(
        _state: &AppState,
        _key_ref: &str,
        _values: &[String],
    ) -> CommandResult<Vec<String>> {
        unavailable()
    }

    pub(super) fn origins_untrust(
        _state: &AppState,
        _key_ref: &str,
        _values: &[String],
    ) -> CommandResult<Vec<String>> {
        unavailable()
    }
}
