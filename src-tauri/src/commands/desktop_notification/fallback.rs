//! 没有原生通知实现的平台（不是 Windows / macOS / Linux）：走 tauri-plugin-notification，没有点击回调。

use crate::notify::request::NotifyRequest;
use tauri::AppHandle;

pub(super) fn show(
    app: &AppHandle,
    _owner: &str,
    request: &NotifyRequest,
) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification()
        .builder()
        .title(&request.title)
        .body(&request.body)
        .show()
        .map_err(|error| error.to_string())
}
