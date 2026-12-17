//! 打开窗口与壳页启动：授权核对、声明查找、规格降级、摆位、登记、建窗。

use tauri::{AppHandle, Manager};

use super::builder;
use super::spec::{self, WindowGrants, WindowSpec};
use super::types::{
    PluginWindowBootstrap, PluginWindowOpenRequest, PluginWindowOpenResult, PluginWindowState,
};
use super::{codes, events, placement, WindowEntry};
use crate::commands::error::SerializableError;
use crate::ipc::constants::windows::{is_plugin_window, is_workspace_window, MAIN};
use crate::plugin::manifest::{PluginWindowContent, PluginWindowContribution};
use crate::plugin::registry::{PluginRecord, STATUS_ENABLED};
use crate::plugin::registry_permissions::{
    PERMISSION_UI_WINDOW, PERMISSION_UI_WINDOW_ALWAYS_ON_TOP, PERMISSION_UI_WINDOW_HIDE_TASKBAR,
    PERMISSION_UI_WINDOW_POSITION, PERMISSION_UI_WINDOW_TRANSPARENT,
};
use crate::plugin::workspace::PluginWorkspaceError;
use crate::state::AppState;

/// 会话剩余不足这么久时，壳页重新启动（重载）会换发新会话。
const SESSION_RENEW_MARGIN_SECS: i64 = 5 * 60;

pub(super) fn granted(state: &AppState, plugin_id: &str, workspace_id: &str, perm: &str) -> bool {
    state
        .plugin_manager
        .registry()
        .workspace_permission_granted(plugin_id, workspace_id, perm)
        .unwrap_or(false)
}

pub(super) fn surface_error(error: PluginWorkspaceError) -> SerializableError {
    match error {
        PluginWorkspaceError::Disabled | PluginWorkspaceError::PermissionDenied => {
            codes::permission_denied("plugin or workspace is not available")
        }
        PluginWorkspaceError::NotFound => codes::not_declared(),
        other => codes::open_failed("session", other),
    }
}

fn enabled_record(state: &AppState, plugin_id: &str) -> Result<PluginRecord, SerializableError> {
    let record = state
        .plugin_manager
        .registry()
        .get(plugin_id)
        .map_err(|error| codes::open_failed("registry", error))?;
    require_enabled(record)
}

/// 停用、卸载（墓碑）或已不在注册表的插件一律拒绝：打开与壳页启动共用。
fn require_enabled(record: Option<PluginRecord>) -> Result<PluginRecord, SerializableError> {
    record
        .filter(|record| record.status == STATUS_ENABLED)
        .ok_or_else(|| codes::permission_denied("plugin is not enabled"))
}

fn declared_window(
    record: &PluginRecord,
    window_id: &str,
) -> Result<PluginWindowContribution, SerializableError> {
    record
        .manifest
        .contributions
        .as_ref()
        .and_then(|value| value.windows.iter().find(|window| window.id == window_id))
        .cloned()
        .ok_or_else(codes::not_declared)
}

pub(super) fn plugin_name(record: &PluginRecord) -> String {
    record
        .manifest
        .display_name
        .clone()
        .unwrap_or_else(|| record.manifest.name.clone())
}

/// 发起方是否有权代 `plugin_id` 打开窗口。
fn authorize_opener(
    state: &AppState,
    caller_label: &str,
    request: &PluginWindowOpenRequest,
) -> Result<(), SerializableError> {
    if is_plugin_window(caller_label) {
        let own = super::get(caller_label).ok_or_else(codes::not_found)?;
        if own.plugin_id != request.plugin_id {
            return Err(codes::permission_denied("other plugin"));
        }
        return Ok(());
    }
    if !is_workspace_window(caller_label) {
        return Err(codes::permission_denied("caller"));
    }
    if let Some(instance_id) = request.instance_id.as_deref() {
        let owner = state
            .plugin_workspace
            .session_plugin_id(instance_id)
            .map_err(|_| codes::permission_denied("surface session"))?;
        if owner != request.plugin_id {
            return Err(codes::permission_denied("other plugin"));
        }
    }
    Ok(())
}

/// 用户操作打开（`window.open`、宿主入口）。
pub(crate) fn open(
    app: &AppHandle,
    state: &AppState,
    caller_label: &str,
    request: PluginWindowOpenRequest,
) -> Result<PluginWindowOpenResult, SerializableError> {
    authorize_opener(state, caller_label, &request)?;
    if !request.user_activated {
        return Err(codes::activation_required());
    }
    let opener = if is_plugin_window(caller_label) {
        super::get(caller_label)
            .map(|entry| entry.opener_label)
            .unwrap_or_else(|| MAIN.to_string())
    } else {
        caller_label.to_string()
    };
    open_declared(
        app,
        state,
        &request.plugin_id,
        &request.window_id,
        &opener,
        true,
        super::gesture::PLUGIN_OPEN_GESTURE,
    )
}

fn resolve_spec(
    state: &AppState,
    record: &PluginRecord,
    declared: &PluginWindowContribution,
    workspace_id: &str,
) -> WindowSpec {
    let plugin_id = record.plugin_id.as_str();
    let grants = WindowGrants {
        always_on_top: granted(
            state,
            plugin_id,
            workspace_id,
            PERMISSION_UI_WINDOW_ALWAYS_ON_TOP,
        ),
        hide_taskbar: granted(
            state,
            plugin_id,
            workspace_id,
            PERMISSION_UI_WINDOW_HIDE_TASKBAR,
        ),
        transparent: granted(
            state,
            plugin_id,
            workspace_id,
            PERMISSION_UI_WINDOW_TRANSPARENT,
        ),
        position: granted(
            state,
            plugin_id,
            workspace_id,
            PERMISSION_UI_WINDOW_POSITION,
        ),
    };
    spec::resolve(
        declared,
        &plugin_name(record),
        grants,
        spec::platform_caps(),
    )
}

fn reuse(app: &AppHandle, entry: &WindowEntry, focus: bool) -> PluginWindowOpenResult {
    if focus {
        if let Some(window) = app.get_window(&entry.label) {
            crate::commands::window_workspace::reveal(&window);
        }
    }
    PluginWindowOpenResult {
        window_handle: entry.handle.clone(),
        reused: true,
    }
}

/// 打开 manifest 声明的窗口（各入口共用）。`gesture` 由入口给出、只管 L3 门槛；`focus` 只管抢焦点。
pub(super) fn open_declared(
    app: &AppHandle,
    state: &AppState,
    plugin_id: &str,
    window_id: &str,
    opener_label: &str,
    focus: bool,
    gesture: super::gesture::UserGesture,
) -> Result<PluginWindowOpenResult, SerializableError> {
    super::auth_gate::require_signed_in()?;
    let record = enabled_record(state, plugin_id)?;
    let declared = declared_window(&record, window_id)?;
    let content = declared.content();
    let workspace_id = content.anchor_workspace().to_string();
    if !granted(state, plugin_id, &workspace_id, PERMISSION_UI_WINDOW) {
        return Err(codes::permission_denied(PERMISSION_UI_WINDOW));
    }
    let spec = resolve_spec(state, &record, &declared, &workspace_id);
    if spec.single_instance {
        if let Some(existing) = super::find_open(plugin_id, window_id) {
            return Ok(reuse(app, &existing, focus));
        }
    }
    let base = new_entry(
        state,
        plugin_id,
        window_id,
        &workspace_id,
        opener_label,
        spec,
    );
    if let PluginWindowContent::Web { web, .. } = content {
        return super::web::open::open(app, state, base, &declared, web, focus, gesture);
    }
    let session = state
        .plugin_workspace
        .open_window_surface(plugin_id, &workspace_id, state.plugin_ui_port)
        .map_err(surface_error)?;
    let entry = WindowEntry {
        session: Some(session),
        ..base
    };
    launch(app, state, entry, focus, |place, entry| {
        builder::build(app, &entry.label, &entry.spec, place).map(|_| ())
    })
}

fn new_entry(
    state: &AppState,
    plugin_id: &str,
    window_id: &str,
    workspace_id: &str,
    opener_label: &str,
    spec: WindowSpec,
) -> WindowEntry {
    WindowEntry {
        label: super::next_label(),
        handle: super::next_handle(),
        plugin_id: plugin_id.to_string(),
        window_id: window_id.to_string(),
        workspace_id: workspace_id.to_string(),
        opener_label: opener_label.to_string(),
        scope_user_hash: state.user_hash(),
        session: None,
        web: None,
        spec,
        layout_id: None,
        closing: None,
    }
}

fn close_session(state: &AppState, entry: &WindowEntry) {
    if let Some(session) = &entry.session {
        state.plugin_workspace.close(&session.instance_id);
    }
}

/// 登记（含上限）→ 摆位 → 建窗 → 广播。普通窗口与网页窗口共用，失败时回滚登记与会话。
pub(super) fn launch(
    app: &AppHandle,
    state: &AppState,
    entry: WindowEntry,
    focus: bool,
    build: impl FnOnce(&builder::Placement, &WindowEntry) -> Result<(), SerializableError>,
) -> Result<PluginWindowOpenResult, SerializableError> {
    if !super::try_insert(entry.clone()) {
        close_session(state, &entry);
        return Err(codes::limit_reached());
    }
    let place = placement::resolve(
        app,
        state,
        &entry.plugin_id,
        &entry.window_id,
        &entry.spec,
        &entry.opener_label,
        focus,
    );
    if let Err(error) = build(&place, &entry) {
        super::remove(&entry.label);
        close_session(state, &entry);
        return Err(error);
    }
    let web_kind = entry.web.map(|web| web.kind);
    tracing::info!(plugin_id = %entry.plugin_id, window_id = %entry.window_id, ?web_kind, "plugin window opened");
    events::emit_changed(app, &entry, PluginWindowState::Opened, None);
    Ok(PluginWindowOpenResult {
        window_handle: entry.handle,
        reused: false,
    })
}

/// 壳页启动：只认调用方自己的 label；会话快过期时换发。
///
/// 同时回传该窗口所属插件的注册表记录（只有这一个插件），壳页据此做与侧栏一致的
/// 第一层能力校验；插件已停用或卸载时启动失败。
pub(crate) fn bootstrap(
    state: &AppState,
    caller_label: &str,
) -> Result<PluginWindowBootstrap, SerializableError> {
    if !is_plugin_window(caller_label) {
        return Err(codes::permission_denied("caller is not a plugin window"));
    }
    let entry = super::get(caller_label).ok_or_else(codes::not_found)?;
    // 网页窗口没有壳页与会话。
    let mut session = entry
        .session
        .clone()
        .ok_or_else(|| codes::permission_denied("web window has no shell"))?;
    let plugin = enabled_record(state, &entry.plugin_id)?;
    let now = chrono::Utc::now().timestamp();
    if session.expires_at - now < SESSION_RENEW_MARGIN_SECS {
        let renewed = state
            .plugin_workspace
            .open_window_surface(&entry.plugin_id, &entry.workspace_id, state.plugin_ui_port)
            .map_err(surface_error)?;
        state.plugin_workspace.close(&session.instance_id);
        super::update(caller_label, |item| item.session = Some(renewed.clone()));
        session = renewed;
    }
    let position_notice =
        entry.spec.position_granted && super::position::take_first_notice(&entry.plugin_id);
    Ok(PluginWindowBootstrap {
        window_handle: entry.handle,
        plugin_id: entry.plugin_id,
        window_id: entry.window_id,
        workspace_id: entry.workspace_id,
        title: entry.spec.title.clone(),
        session,
        capabilities: entry.spec.capabilities(),
        layout_id: entry.layout_id,
        position_notice,
        plugin,
    })
}

#[cfg(test)]
#[path = "ops_tests.rs"]
mod tests;
