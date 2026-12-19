//! 多窗口：运行期新建工作区窗口，以及「最近聚焦的工作区窗口」跟踪。
//!
//! 工作区窗口与 `main` 共用同一前端入口与外观（无边框、透明、系统毛玻璃），
//! 各自持有独立的前端状态；宿主侧共享同一套 AppState / sidecar。建窗口的命令在
//! [`super::window_threads`]（对话归窗口）。设计见 `docs/多窗口与岛独立窗口方案.md`。

use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::windows as win_labels;
use crate::state::AppState;
use crate::storage::{window_threads, window_workspaces};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, Window};

const OP_OPEN: &str = "thread_open_in_new_window";
/// 与 `tauri.conf.json` 中 `main` 的声明保持一致。
const DEFAULT_WIDTH: f64 = 1280.0;
const DEFAULT_HEIGHT: f64 = 800.0;
const MIN_WIDTH: f64 = 1100.0;
const MIN_HEIGHT: f64 = 600.0;
/// 新窗口相对当前窗口的层叠偏移（逻辑像素）。
const CASCADE_OFFSET: f64 = 32.0;
/// window-state 插件里所有工作区窗口共用的记录键：新窗口沿用上一次工作区窗口的尺寸。
pub const WINDOW_STATE_WORKSPACE_KEY: &str = "workspace";

static WINDOW_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_FOCUSED: Mutex<Option<String>> = Mutex::new(None);

pub(crate) fn open_err(step: &'static str, e: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(
        crate::commands::window::codes::OP_FAILED,
        format!("{OP_OPEN}.{step}: {e}"),
    )
}

/// window-state 按 label 记尺寸；运行期窗口 label 带序号，统一映射成一个键。
pub fn window_state_label(label: &str) -> &str {
    if label.starts_with(win_labels::WORKSPACE_PREFIX) {
        WINDOW_STATE_WORKSPACE_KEY
    } else {
        label
    }
}

/// 窗口图标：`main` 在 setup 里、新窗口在创建后各套一次；有主题窗口图标时用主题的。
pub fn apply_app_icon(window: &Window) {
    if let Some(icon) = crate::commands::ui_theme::window_icon::current_icon() {
        let _ = window.set_icon(icon);
    }
}

/// `on_window_event` 的 `Focused(true)` 调用：只记工作区窗口，浏览器子视图等不参与。
pub fn note_focused(label: &str) {
    if !win_labels::is_workspace_window(label) {
        return;
    }
    if let Ok(mut guard) = LAST_FOCUSED.lock() {
        *guard = Some(label.to_owned());
    }
}

/// `Focused(true)`：记录最近聚焦，并让持久化的当前项目跟随该窗口。
///
/// 持久化值驱动 `fs_guard` 主工作区、默认 CWD、全局对话的 scope 回退与重启恢复，
/// 所以它应当是用户正在操作的那个窗口的项目。未登记的窗口（单窗口）不写。
pub fn on_window_focused(app: &AppHandle, label: &str) {
    if !win_labels::is_workspace_window(label) {
        return;
    }
    note_focused(label);
    let Some(assigned) = window_workspaces::lookup(label) else {
        return;
    };
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        let _account_scope = state.account_scope_write_lock.read().await;
        let user_root = state.user_root();
        match window_workspaces::persisted_active_uuid(&user_root) {
            Ok(persisted) if persisted == assigned => return,
            Ok(_) => {}
            Err(error) => {
                tracing::warn!("window focus: read active workspace: {error}");
                return;
            }
        }
        if let Err(error) =
            crate::storage::workspace_ops::set_active_uuid(&user_root, assigned.as_deref())
        {
            tracing::warn!("window focus: persist active workspace: {error}");
            return;
        }
        if let Err(error) = crate::commands::workspace::sync_runtime(&state).await {
            tracing::warn!("window focus: sync workspace runtime: {error}");
        }
    });
}

/// `Destroyed`：注销窗口打开的对话与项目，并收回它在白名单里的附加作用域。
pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    if let Ok(mut guard) = LAST_FOCUSED.lock() {
        if guard.as_deref() == Some(label) {
            *guard = None;
        }
    }
    if window_threads::forget(label) {
        super::window_threads::notify_owners_changed(app);
    }
    if !window_workspaces::forget(label) {
        return;
    }
    let app = app.clone();
    crate::runtime::spawn_background(async move {
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        let _account_scope = state.account_scope_write_lock.read().await;
        if let Err(error) = crate::commands::workspace::sync_runtime(&state).await {
            tracing::warn!("window destroyed: sync workspace runtime: {error}");
        }
    });
}

/// 调用窗口切换到 `uuid`（`None` = 全局）。项目不互斥，不会被拒。
pub fn claim_for_window<R: Runtime>(window: &Window<R>, uuid: Option<&str>) {
    window_workspaces::claim(window.label(), uuid);
}

/// 枚举工作区窗口。
///
/// 用 `windows()` 而不是 `webview_windows()`：主窗口经 `Window::add_child` 挂上浏览器标签后
/// 不再算 `WebviewWindow`，后者会把它漏掉，托盘隐藏 / 恢复就动不了主窗口。
fn workspace_windows<R: Runtime>(app: &AppHandle<R>) -> Vec<Window<R>> {
    app.windows()
        .into_iter()
        .filter(|(label, _)| win_labels::is_workspace_window(label))
        .map(|(_, window)| window)
        .collect()
}

/// 托盘菜单文案：任一工作区窗口可见即视为「已显示」。
pub fn any_workspace_window_visible(app: &AppHandle) -> bool {
    let windows = workspace_windows(app);
    windows.is_empty()
        || windows
            .iter()
            .any(|window| window.is_visible().unwrap_or(true))
}

/// 托盘「隐藏」：收起全部工作区窗口。
///
/// Windows 由通用托盘调用；macOS 由菜单栏托盘左键调用（`window::toggle_main_window_visibility`），
/// tao 的 `hide` 在 mac 上就是 `NSWindow orderOut:`。
pub fn hide_workspace_windows(app: &AppHandle) {
    for window in workspace_windows(app) {
        // macOS：全屏窗口先退出全屏再隐藏，否则留下黑屏的全屏空间（保护清单 §67）。
        #[cfg(target_os = "macos")]
        let _ = super::window_hide_macos::hide_window(&window);
        #[cfg(not(target_os = "macos"))]
        let _ = window.hide();
    }
}

/// 托盘恢复：显示全部工作区窗口，最近聚焦的那个放到最前。
///
/// macOS 由菜单栏托盘 / 程序坞图标调用（`window::show_main_window`）；`set_focus` 在 mac 上是
/// `makeKeyAndOrderFront:` + 激活应用，与 Windows 的前台化语义一致。
pub fn reveal_workspace_windows(app: &AppHandle) {
    for window in workspace_windows(app) {
        let _ = window.show();
        let _ = window.unminimize();
    }
    if let Some(window) = last_focused_workspace_window(app) {
        let _ = window.set_focus();
    }
}

/// 登出：关闭 `main` 以外的全部工作区窗口，只留 `main` 显示登录页。
///
/// 由宿主直接销毁，不依赖各窗口前端自行关闭——窗口可能正卡住或在重载。
pub fn close_secondary_workspace_windows<R: Runtime>(app: &AppHandle<R>) {
    let mut closed = 0usize;
    for window in workspace_windows(app) {
        if window.label() == win_labels::MAIN {
            continue;
        }
        match window.destroy() {
            Ok(()) => closed += 1,
            Err(error) => tracing::warn!(label = window.label(), "close workspace window: {error}"),
        }
    }
    if closed == 0 {
        return;
    }
    if let Some(main) = app.get_window(win_labels::MAIN) {
        reveal(&main);
    }
    tracing::info!(closed, "workspace windows closed on logout");
}

/// 最近聚焦且仍存在的工作区窗口；都没有时回退 `main`。
///
/// 托盘恢复、第二次启动、系统通知点击、定时任务提醒都应作用于它，而不是写死 `main`。
/// 返回 [`Window`]：挂着浏览器标签的主窗口用 `get_webview_window` 取不到。
pub fn last_focused_workspace_window<R: Runtime>(app: &AppHandle<R>) -> Option<Window<R>> {
    let remembered = LAST_FOCUSED.lock().ok().and_then(|guard| guard.clone());
    remembered
        .and_then(|label| app.get_window(&label))
        .or_else(|| app.get_window(win_labels::MAIN))
        .or_else(|| {
            app.windows()
                .into_iter()
                .find(|(label, _)| win_labels::is_workspace_window(label))
                .map(|(_, window)| window)
        })
}

/// 岛形态的状态（形态 / 几何 / 尺寸）是进程级单例，只挂在 `main` 上；
/// 其它工作区窗口不能变形。四期岛独立成窗口后改为只认岛窗口。
pub fn require_island_host(label: &str) -> CommandResult<()> {
    if label == win_labels::MAIN {
        return Ok(());
    }
    Err(SerializableError::new(
        crate::commands::window::codes::OP_FAILED,
        format!("window_set_form: island is only available on the main window, not {label}"),
    ))
}

/// 把窗口拉回前台：显示 + 取消最小化 + 聚焦。
pub fn reveal<R: Runtime>(window: &Window<R>) {
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

pub(crate) fn next_label() -> String {
    let seq = WINDOW_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    format!("{}{stamp}-{seq}", win_labels::WORKSPACE_PREFIX)
}

/// 新建一个 label 为 `label` 的工作区窗口（登记由调用方先做）。
///
/// 以调用窗口为参照层叠摆放；先隐藏创建，套好图标与毛玻璃再显示，避免首帧白闪。
pub(crate) fn build_workspace_window(
    app: &AppHandle,
    caller: &Window,
    label: &str,
) -> CommandResult<()> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title(crate::product::DISPLAY_NAME)
        .inner_size(DEFAULT_WIDTH, DEFAULT_HEIGHT)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .resizable(true)
        .transparent(true)
        .shadow(true)
        .visible(false);
    // 与主窗口的 `tauri.conf.json` / `tauri.macos.conf.json` 对齐：macOS 原生交通灯 +
    // Overlay 标题栏，其它平台无系统装饰、由前端自绘按钮（mac 分支）。
    let mut builder = crate::commands::window::apply_native_window_chrome(builder);
    if let Ok(origin) = caller.outer_position() {
        let logical = origin.to_logical::<f64>(caller.scale_factor().unwrap_or(1.0));
        builder = builder.position(logical.x + CASCADE_OFFSET, logical.y + CASCADE_OFFSET);
    } else {
        builder = builder.center();
    }
    let created = builder.build().map_err(|e| open_err("build", e))?;
    let host = AsRef::<tauri::Webview>::as_ref(&created).window();
    apply_app_icon(&host);
    crate::brand::apply_window_title(&host);
    let dark = matches!(created.theme(), Ok(tauri::Theme::Dark));
    let _ = crate::commands::window::apply_window_backdrop(&host, dark);
    if let Err(e) = created.show() {
        let _ = created.destroy();
        return Err(open_err("show", e));
    }
    let _ = created.set_focus();
    note_focused(label);
    tracing::info!(label = %label, "workspace window opened");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_windows_share_one_window_state_key() {
        assert_eq!(
            window_state_label("workspace-17-1"),
            WINDOW_STATE_WORKSPACE_KEY
        );
        assert_eq!(window_state_label("main"), "main");
    }

    #[test]
    fn generated_labels_are_unique_workspace_labels() {
        let a = next_label();
        let b = next_label();
        assert_ne!(a, b);
        assert!(win_labels::is_workspace_window(&a));
        assert!(a
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
    }

    #[test]
    fn only_main_window_can_become_the_island() {
        assert!(require_island_host(win_labels::MAIN).is_ok());
        assert!(require_island_host("workspace-1-1").is_err());
    }

    #[test]
    fn focus_tracking_ignores_non_workspace_windows() {
        note_focused("workspace-1-1");
        note_focused("browser-tab-g1-x");
        assert_eq!(
            LAST_FOCUSED.lock().unwrap().as_deref(),
            Some("workspace-1-1")
        );
    }
}
