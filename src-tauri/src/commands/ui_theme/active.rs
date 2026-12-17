//! 应用 / 退回 / 重置当前主题（方案 2.8、4.5）。三条都写 `active.json` 并广播 `ui_theme_changed`；
//! 退回和重置把要恢复的布局备份带回给前端。

use super::{account_themes_root, blocking, notify_changed};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::theme::active::{self, ApplyLayout};
use crate::theme::report::ThemeActiveState;
#[cfg(feature = "gui")]
use tauri::{AppHandle, State};

fn announce(app: &AppHandle, state: &AppState, active_state: &ThemeActiveState) {
    notify_changed(
        app,
        &state.user_root(),
        active_state.theme_id.clone(),
        active_state.revision,
    );
}

/// 应用一个已导入的主题。`applyLayout` 为真且主题带面板布局时，`layoutBackup`（用户当前布局）
/// 只在还没有备份时记下；`layoutRevision` 是前端布局的修订号，退回时据此判断用户有没有再改过。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    theme_id: String,
    apply_layout: bool,
    layout_backup: Option<serde_json::Value>,
    layout_revision: Option<u64>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThemeActiveState> {
    let _guard = account_write_guard(&state, &scope_token, "ui_theme_apply").await?;
    let root = account_themes_root(&state);
    let layout = ApplyLayout {
        apply_layout,
        layout_backup,
        layout_revision,
    };
    let result = blocking(move || active::apply(&root, &theme_id, layout)).await?;
    announce(&app, &state, &result);
    Ok(result)
}

/// 退回上一个还存在的主题；没有就回官方主题。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_revert(
    app: AppHandle,
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThemeActiveState> {
    let _guard = account_write_guard(&state, &scope_token, "ui_theme_revert").await?;
    let root = account_themes_root(&state);
    let result = blocking(move || active::revert(&root)).await?;
    announce(&app, &state, &result);
    Ok(result)
}

/// 直接回官方明暗；历史保留。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn ui_theme_reset(
    app: AppHandle,
    state: State<'_, AppState>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThemeActiveState> {
    let _guard = account_write_guard(&state, &scope_token, "ui_theme_reset").await?;
    let root = account_themes_root(&state);
    let result = blocking(move || active::reset(&root)).await?;
    announce(&app, &state, &result);
    Ok(result)
}
