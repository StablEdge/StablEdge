//! 示例卡「查看」浮层的两条命令（契约 starter-card-view §1、§2），只做薄壳：找卡与签发在
//! `PluginWorkspaceService::open_starter_view_surface`，错误码见 `docs/error-codes.md` §95。
//!
//! - `plugin_starter_view_open`：前端只交插件、卡片 id 和来源，workspace 与 `ref` 由宿主从当前
//!   卡片列表取；界面语言由宿主读 `ui.locale` 偏好，原样放进 `initial_context.locale`。
//! - `plugin_starter_view_close`：关浮层时收回会话，复用工作区的 `close`。

use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::starter::view::{
    PluginStarterViewCloseRequest, PluginStarterViewOpenRequest, PluginStarterViewSession,
};
use crate::plugin::window::web::title_i18n;
use crate::state::AppState;

fn open_starter_view(
    state: &AppState,
    request: &PluginStarterViewOpenRequest,
) -> CommandResult<PluginStarterViewSession> {
    let locale = title_i18n::current_tag(Some(state));
    state
        .plugin_workspace
        .open_starter_view_surface(request, &state.user_id(), &locale, state.plugin_ui_port)
        .map_err(|error| SerializableError::new(error.code(), error.to_string()))
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_starter_view_open(
    state: State<'_, AppState>,
    request: PluginStarterViewOpenRequest,
) -> CommandResult<PluginStarterViewSession> {
    open_starter_view(&state, &request)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_starter_view_close(
    state: State<'_, AppState>,
    request: PluginStarterViewCloseRequest,
) -> CommandResult<()> {
    state.plugin_workspace.close(&request.instance_id);
    Ok(())
}
