//! 插件独立窗口命令（薄入口，业务在 `plugin::window`）。
//!
//! 一律注入 `tauri::Window`（主窗口挂着浏览器标签时 `WebviewWindow` 解析会失败），
//! 按调用方 label 核对身份；插件窗口能调哪些命令由 `plugin::window::guard` 决定。

#[cfg(feature = "gui")]
use tauri::{AppHandle, State, Window};

use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::windows::MAIN;
use crate::plugin::window::{
    self, PluginWindowBootstrap, PluginWindowCloseReason, PluginWindowDisplay, PluginWindowInfo,
    PluginWindowLayoutResult, PluginWindowOpenRequest, PluginWindowOpenResult,
    PluginWindowPositionRequest, PluginWindowTargetRequest,
};
use crate::state::AppState;

/// 打开 manifest 声明的窗口；`single_instance` 时已打开则聚焦并返回旧 handle。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_open(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginWindowOpenRequest,
) -> CommandResult<PluginWindowOpenResult> {
    window::open(&app, &state, window.label(), request)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_close(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginWindowTargetRequest,
) -> CommandResult<()> {
    window::close(&app, &state, window.label(), request)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_focus(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginWindowTargetRequest,
) -> CommandResult<()> {
    window::focus(&app, &state, window.label(), request)
}

/// 改调用方自己窗口的标题后半段；返回宿主加前缀后的完整标题。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_set_title(
    app: AppHandle,
    window: Window,
    title: String,
) -> CommandResult<String> {
    window::set_title(&app, window.label(), &title)
}

#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_set_layout(
    app: AppHandle,
    window: Window,
    layout_id: String,
) -> CommandResult<PluginWindowLayoutResult> {
    window::set_layout(&app, window.label(), &layout_id)
}

/// 壳页启动：按调用方 label 取 session 与实际生效能力；非插件窗口调用拒绝。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_bootstrap(
    window: Window,
    state: State<'_, AppState>,
) -> CommandResult<PluginWindowBootstrap> {
    window::bootstrap(&state, window.label())
}

/// 壳页内容就绪后显示自己（建窗时隐藏）。只作用于调用方自己的插件窗口，可重复调用；
/// 是否聚焦按建窗时的记录（随启动打开的窗口不抢焦点）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_reveal(app: AppHandle, window: Window) -> CommandResult<()> {
    window::reveal(&app, window.label())
}

/// 主窗口 / 托盘「插件窗口」列表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_list(window: Window) -> CommandResult<Vec<PluginWindowInfo>> {
    window::list(window.label())
}

/// `ui.window.position`：相对显示器工作区的逻辑坐标，宿主夹紧、限频。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_set_position(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    request: PluginWindowPositionRequest,
) -> CommandResult<()> {
    window::set_position(&app, &state, window.label(), request)
}

/// `ui.window.position`：显示器序号与工作区尺寸（不含坐标与鼠标位置）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_displays(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
) -> CommandResult<Vec<PluginWindowDisplay>> {
    window::displays(&app, &state, window.label())
}

/// 宿主安全弹窗让出置顶：`suspend=true` 取得租约（返回租约号），`false` 带租约号释放。
/// 只允许主窗口调用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_yield_topmost(
    app: AppHandle,
    window: Window,
    suspend: bool,
    lease: Option<String>,
) -> CommandResult<Option<String>> {
    if window.label() != MAIN {
        return Err(SerializableError::new(
            window::guard::COMMAND_DENIED_CODE,
            "只有主窗口可以让出插件窗口置顶",
        ));
    }
    if suspend {
        return Ok(Some(window::topmost::acquire(&app)));
    }
    if let Some(lease) = lease.as_deref() {
        window::topmost::release(&app, lease);
    }
    Ok(None)
}

/// 主窗口告诉宿主自己停在哪一页（用户 11-18 定：未登录时不显示插件窗口）。
///
/// `signed_in=false`：登录页或强制改密页，关登录闸门并关掉全部插件窗口。会话失效、设备冲突、
/// 跨窗口登出、重载后恢复失败这些路径宿主自己感知不到，靠这一条兜底。
/// `signed_in=true`：进了主界面。宿主不信这个说法，自己核对已登录后才开闸，并按常驻名单打开主窗口
/// （同一作用域只一次）。只允许主窗口调用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_window_auth_gate(
    app: AppHandle,
    window: Window,
    state: State<'_, AppState>,
    signed_in: bool,
) -> CommandResult<()> {
    if window.label() != MAIN {
        return Err(SerializableError::new(
            window::guard::COMMAND_DENIED_CODE,
            "只有主窗口可以切换插件窗口的登录闸门",
        ));
    }
    if signed_in {
        window::resident::open_on_startup(&app, &state).await;
    } else {
        window::auth_gate::close(PluginWindowCloseReason::Logout);
    }
    Ok(())
}
