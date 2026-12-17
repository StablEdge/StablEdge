//! 主题库：列表、读取（规范化 manifest + 资源清单）、按块读资源、导出、删除。

use super::asset_chunk::ThemeAssetChunk;
use super::{account_themes_root, blocking, notify_changed, APP_VERSION};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::theme::export::export_theme;
use crate::theme::report::{ThemeActiveState, ThemeExportResult, ThemePayload, ThemeSummary};
use crate::theme::{active, samples, store};
use std::path::PathBuf;
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

/// 主题库里的全部主题（新导入的在前），带「是否正在用」。
///
/// 列之前先补内置示例主题（`theme::samples::seed_missing`）：这是幂等的首用初始化写入，
/// 不过 account_write_guard——只往主题库加宿主自带的包，不改用户已有的主题和当前主题。
/// 数据维护期间或读不到当前主题时跳过；种失败只记日志，不影响列表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_list(state: State<'_, AppState>) -> CommandResult<Vec<ThemeSummary>> {
    let root = account_themes_root(&state);
    let maintenance = state.maintenance_active();
    blocking(move || {
        let active_id = active::active_id(&root);
        if !maintenance && active_id.is_ok() {
            if let Err(error) = samples::seed_missing(&root, APP_VERSION) {
                tracing::warn!(code = error.code, "seed sample themes failed");
            }
        }
        store::list(&root, active_id?.as_deref())
    })
    .await
}

/// 读一个主题；`themeId` 缺省取当前主题，当前是官方主题时返回空。`revision` 是 `active.json`
/// 的修订号，各窗口据此丢掉过期的结果。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_load(
    state: State<'_, AppState>,
    theme_id: Option<String>,
) -> CommandResult<Option<ThemePayload>> {
    let root = account_themes_root(&state);
    blocking(move || {
        let current = active::read(&root)?;
        match theme_id.or_else(|| current.theme_id.clone()) {
            Some(theme_id) => store::load_payload_with_layout(&root, &theme_id, &current).map(Some),
            None => Ok(None),
        }
    })
    .await
}

/// 按块读资源原始字节：`length` 1～8 MB，`assetHash` 必须在这个主题的资源清单里。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_asset_read(
    state: State<'_, AppState>,
    theme_id: String,
    asset_hash: String,
    offset: u64,
    length: u64,
) -> CommandResult<ThemeAssetChunk> {
    let root = account_themes_root(&state);
    blocking(move || store::read_theme_asset(&root, &theme_id, &asset_hash, offset, length))
        .await
        .map(ThemeAssetChunk)
}

/// 导出成 `.sdt`。`outputPath` 只接受系统保存对话框给的路径（命令只许应用界面调）；
/// `workspace` 是要一并带上的当前面板布局（插件面板已换成 `pluginSlot`），不带就照原主题。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_export(
    state: State<'_, AppState>,
    theme_id: String,
    output_path: String,
    workspace: Option<serde_json::Value>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThemeExportResult> {
    let _guard = account_write_guard(&state, &scope_token, "ui_theme_export").await?;
    let root = account_themes_root(&state);
    let output = PathBuf::from(output_path);
    blocking(move || export_theme(&root, &theme_id, &output, workspace)).await
}

/// 删除主题。删的是正在用的主题时先回官方主题，返回重置后的状态（带要恢复的布局备份），
/// 否则返回空。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    theme_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<Option<ThemeActiveState>> {
    let _guard = account_write_guard(&state, &scope_token, "ui_theme_delete").await?;
    let root = account_themes_root(&state);
    let user_root = state.user_root();
    let reset = blocking(move || {
        store::theme_dir(&root, &theme_id)?;
        let reset = if active::active_id(&root)?.as_deref() == Some(theme_id.as_str()) {
            Some(active::reset(&root)?)
        } else {
            None
        };
        store::delete(&root, &theme_id)?;
        active::forget(&root, &theme_id)?;
        Ok(reset)
    })
    .await?;
    if let Some(state) = &reset {
        notify_changed(&app, &user_root, state.theme_id.clone(), state.revision);
    }
    Ok(reset)
}
