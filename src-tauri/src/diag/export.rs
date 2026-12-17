//! 「打包日志」入口：宿主弹保存对话框，用户选好位置后在后台线程写 zip。
//! 写包本身在 [`super::export_core`]（终端桥与离线打包共用）。

#[cfg(feature = "gui")]
use tauri::Manager;
#[cfg(feature = "gui")]
use tauri_plugin_dialog::DialogExt;

use super::bundle::LogBundleResult;
use super::codes::{DIAG_BUNDLE_DIALOG_FAILED, DIAG_BUNDLE_WRITE_FAILED};
use super::constants::{BUNDLE_EXTENSION, BUNDLE_FILTER_NAME};
use super::export_core::{default_file_name, export_to_file, BundleIdentity};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;

/// 弹出保存对话框并写日志包；用户取消返回 `None`。
pub async fn export_with_dialog(app: tauri::AppHandle) -> CommandResult<Option<LogBundleResult>> {
    let dialog_app = app.clone();
    let file_name = default_file_name(&chrono::Local::now());
    let picked = crate::runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_file_name(file_name)
            .add_filter(BUNDLE_FILTER_NAME, &[BUNDLE_EXTENSION])
            .blocking_save_file()
    })
    .await
    .map_err(|e| SerializableError::new(DIAG_BUNDLE_DIALOG_FAILED, e.to_string()))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let dest = picked
        .into_path()
        .map_err(|e| SerializableError::new(DIAG_BUNDLE_WRITE_FAILED, e.to_string()))?;

    let package = app.package_info();
    let identity = BundleIdentity {
        app_version: package.version.to_string(),
        product_name: package.name.clone(),
        // 取不到宿主状态时只是少写预览残留一项，日志包照常生成。
        user_root: app.try_state::<AppState>().map(|state| state.user_root()),
    };
    let result = crate::runtime::spawn_blocking(move || export_to_file(dest, &identity))
        .await
        .map_err(|e| SerializableError::new(DIAG_BUNDLE_WRITE_FAILED, e.to_string()))??;
    Ok(Some(result))
}
