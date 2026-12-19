//! 「打包日志」入口：宿主弹保存对话框，用户选好位置后在后台线程写 zip。
//! 写包本身在 [`super::export_core`]（终端桥与离线打包共用）。

#[cfg(feature = "gui")]
use tauri::Manager;

use super::bundle::LogBundleResult;
use super::codes::{DIAG_BUNDLE_DIALOG_FAILED, DIAG_BUNDLE_WRITE_FAILED};
use super::constants::{BUNDLE_EXTENSION, BUNDLE_FILTER_NAME};
use super::export_core::{default_file_name, export_to_file, BundleIdentity};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::native_file_dialog::{save_file_for_app, NativeFileDialogFilter};
use crate::sidecar::bin_names::display_product_name;
use crate::state::AppState;

/// 弹出保存对话框并写日志包；用户取消返回 `None`。
pub async fn export_with_dialog(app: tauri::AppHandle) -> CommandResult<Option<LogBundleResult>> {
    let file_name = default_file_name(&chrono::Local::now());
    let filter = NativeFileDialogFilter {
        name: BUNDLE_FILTER_NAME.to_owned(),
        extensions: vec![BUNDLE_EXTENSION.to_owned()],
    };
    // Linux 上走宿主自己的文件框（跟随窗口，补录 #14），其它平台照旧走对话框插件。
    let picked = save_file_for_app(&app, file_name, filter)
        .await
        .map_err(|e| SerializableError::new(DIAG_BUNDLE_DIALOG_FAILED, e))?;
    let Some(dest) = picked else {
        return Ok(None);
    };

    let package = app.package_info();
    let identity = BundleIdentity {
        app_version: package.version.to_string(),
        product_name: display_product_name(&package.name).to_owned(),
        // 取不到宿主状态时只是少写预览残留一项，日志包照常生成。
        user_root: app.try_state::<AppState>().map(|state| state.user_root()),
    };
    let result = crate::runtime::spawn_blocking(move || export_to_file(dest, &identity))
        .await
        .map_err(|e| SerializableError::new(DIAG_BUNDLE_WRITE_FAILED, e.to_string()))??;
    Ok(Some(result))
}
