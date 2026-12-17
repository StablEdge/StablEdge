//! 设备级登录页主题（方案 4.1）。登录前就要读，所以 `get` / `asset_read` / `reset` 不过 scope
//! guard（它们不碰任何账号数据）；`set` 从当前账号的主题库复制，照常过 `account_write_guard`；
//! `reset` 只查维护期；`state` 也不要账号。

use super::asset_chunk::ThemeAssetChunk;
use super::{account_themes_root, blocking, device_login_root};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::{account_write_guard, require_not_in_maintenance};
use crate::state::{AccountScopeToken, AppState};
use crate::theme::login_copy::{self, LoginThemePayload, LoginThemeSource, LoginThemeState};
#[cfg(feature = "gui")]
use tauri::State;

/// 当前设备的登录页主题；没设或设成官方时返回空。不需要登录。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_login_theme_get() -> CommandResult<Option<LoginThemePayload>> {
    let root = device_login_root();
    blocking(move || login_copy::get(&root)).await
}

/// 当前选的是哪种登录页主题（官方 / 跟当前主题 / 某个主题）；从没设置过返回空。
/// 只读设备级 `login-theme/source.json`，不碰账号数据，所以不要账号、不过 scope guard。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_login_theme_state() -> CommandResult<Option<LoginThemeState>> {
    let root = device_login_root();
    blocking(move || {
        Ok(login_copy::read_source(&root)?.map(|file| LoginThemeState {
            source: file.source,
            theme_id: file.theme_id,
            set_at_ms: Some(file.set_at_ms),
        }))
    })
    .await
}

/// 按块读登录页主题的资源。不需要登录。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_login_theme_asset_read(
    asset_hash: String,
    offset: u64,
    length: u64,
) -> CommandResult<ThemeAssetChunk> {
    let root = device_login_root();
    blocking(move || login_copy::read_asset(&root, &asset_hash, offset, length))
        .await
        .map(ThemeAssetChunk)
}

/// 选择登录页主题：`"official"`、`"followActive"` 或 `{ themeId }`。影响这台电脑上所有账号的登录页。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_login_theme_set(
    state: State<'_, AppState>,
    source: LoginThemeSource,
    scope_token: AccountScopeToken,
) -> CommandResult<LoginThemeState> {
    let _guard = account_write_guard(&state, &scope_token, "ui_login_theme_set").await?;
    let login_root = device_login_root();
    let themes_root = account_themes_root(&state);
    let key = login_copy::account_key(&state.user_root());
    blocking(move || login_copy::set(&login_root, &themes_root, source, &key)).await
}

/// 登录页上的「恢复官方登录页」：只删设备级副本。不需要登录，但数据维护期间不许写。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_login_theme_reset(state: State<'_, AppState>) -> CommandResult<()> {
    require_not_in_maintenance(&state, "ui_login_theme_reset")?;
    let root = device_login_root();
    blocking(move || login_copy::reset(&root)).await
}
