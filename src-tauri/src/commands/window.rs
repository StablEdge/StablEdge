//! 窗口域（`window`）的宿主侧 command。
//!
//! 本文件是 P1-1b 第 2 步（`window` 域迁移）的落地样本，遵循 P1-1 模板：
//! - 命名遵循 `<domain>_<action>`（domain = `window`）。
//! - 返回 [`CommandResult<T>`] 而非 `Result<T, String>`。
//! - 错误带稳定 `code`（见 [`codes`] 子模块）、人类可读 `message`、默认 `retryable = false`。
//! - 遵循 `docs/工程化落地标准.md` §2.5 "常量与魔法值硬约束"：
//!   所有 `SerializableError.code` 字面量**只**在本文件 [`codes`] 子模块中定义一次，
//!   业务函数**必须**通过 `codes::XXX` 引用；每条命令在函数体内将自身命令名登记为
//!   本地 `const OP: &str = "...";` 常量，所有错误分支只引用 `OP`，不再出现重复的命令名字面量。
//!
//! 业务语义（P1-1b 第 2 步不变更）：
//! - `window_toggle_maximize` 仍返回"切换后窗口是否处于最大化状态"的 `bool`；
//! - `window_is_maximized` 仍返回"当前窗口是否最大化"的 `bool`；
//! - 其余 6 条均返回 `()`；
//! - 所有命令的参数形状与旧版一致——仅命名 / 返回类型规范化。
//!
//! **错误粒度**：当前 8 条命令的底层失败都是 `tauri::Error`（set_size / minimize /
//! maximize / is_maximized / close / start_dragging / set_resizable / set_min_size /
//! set_max_size / center / set_always_on_top），前端调用点对这些失败均无差异化
//! 重试 / 文案诉求（大多走 `.catch(() => {})`）。因此本步采用**单一 code**
//! `WINDOW_OP_FAILED`，具体操作名写入 `message` 便于日志定位；未来如有前端差异化决策需求再拆 sub-code。

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::window_close_policy::exit_with;
use crate::commands::window_geometry::{
    trace_window_geometry, PHASE_LOCK_AFTER, PHASE_LOCK_BEFORE, PHASE_UNLOCK_AFTER,
};
use tauri::{LogicalSize, Size, Window};

/// `window` 域的 `SerializableError.code` 常量。
///
/// 与前端 `src/platform/errorCodes.ts` 的 `ERROR_CODE.WINDOW_*` 必须一一对齐。
pub mod codes {
    /// 所有窗口操作（移动 / 改尺寸 / 最大化 / 关闭 / 置顶等）的统一失败 code。
    ///
    /// `message` 字段形如 `"<op>: <tauri error>"` 或 `"<op>.<step>: <tauri error>"`，
    /// 其中 `<op>` 是命令名（= 函数名），`<step>` 是该命令内部多步操作时的子步骤名。
    pub const OP_FAILED: &str = "WINDOW_OP_FAILED";
}

/// 把一条命令的底层 `tauri::Error` 归一到
/// `SerializableError { code: WINDOW_OP_FAILED, message: "<op>: <e>" }`。
///
/// 用于单步命令（命令体内只有一次可能失败的 tauri 调用）。
fn op_err(op: &'static str, e: tauri::Error) -> SerializableError {
    SerializableError::new(codes::OP_FAILED, format!("{op}: {e}"))
}

/// 把一条命令内某个子步骤的 `tauri::Error` 归一到
/// `SerializableError { code: WINDOW_OP_FAILED, message: "<op>.<step>: <e>" }`。
///
/// 用于组合命令（如 `window_toggle_maximize` 先查询、再切换、再回读），
/// 把子步骤名作为 message 尾缀而非独立 code，便于日志定位。
fn step_err(op: &'static str, step: &'static str, e: tauri::Error) -> SerializableError {
    SerializableError::new(codes::OP_FAILED, format!("{op}.{step}: {e}"))
}

/// 让当前 WebView 进入原生"窗口拖拽"状态（用于自定义标题栏）。
#[tauri::command]
#[specta::specta]
pub fn window_start_dragging(window: Window) -> CommandResult<()> {
    const OP: &str = "window_start_dragging";
    window.start_dragging().map_err(|e| op_err(OP, e))
}

/// 将当前窗口最小化到任务栏。
#[tauri::command]
#[specta::specta]
pub fn window_minimize(window: Window) -> CommandResult<()> {
    const OP: &str = "window_minimize";
    window.minimize().map_err(|e| op_err(OP, e))
}

/// 切换当前窗口的最大化状态；返回**切换后**的最大化状态。
#[tauri::command]
#[specta::specta]
pub fn window_toggle_maximize(window: Window) -> CommandResult<bool> {
    const OP: &str = "window_toggle_maximize";
    let is_maximized = window
        .is_maximized()
        .map_err(|e| step_err(OP, "is_maximized", e))?;
    if is_maximized {
        window
            .unmaximize()
            .map_err(|e| step_err(OP, "unmaximize", e))?;
    } else {
        window.maximize().map_err(|e| step_err(OP, "maximize", e))?;
    }
    window
        .is_maximized()
        .map_err(|e| step_err(OP, "is_maximized_after", e))
}

/// 查询当前窗口是否处于最大化状态。
#[tauri::command]
#[specta::specta]
pub fn window_is_maximized(window: Window) -> CommandResult<bool> {
    const OP: &str = "window_is_maximized";
    window.is_maximized().map_err(|e| op_err(OP, e))
}

/// 关闭当前窗口；主窗口（登录页 / 引导页）直接退出，见 `window_close_policy`。
#[tauri::command]
#[specta::specta]
pub fn window_close(window: Window) -> CommandResult<()> {
    const OP: &str = "window_close";
    use tauri::Manager;
    // 岛形态下先还原工作区几何，window-state 才会记住正确尺寸。
    super::window_form::leave_island_before_exit(window.app_handle());
    super::window_close_policy::close_window(&window).map_err(|e| op_err(OP, e))
}

/// 主窗口托盘图标 id（创建 / 更新都通过它定位，避免重复创建）。
const TRAY_ID: &str = "main-tray";
/// 托盘「显示/隐藏」切换菜单项 id（文案随主窗口可见性变化）。
const TRAY_MENU_TOGGLE: &str = "tray_toggle";
/// 托盘菜单项 id：退出。
const TRAY_MENU_EXIT: &str = "tray_exit";
/// 宿主 setup 阶段的默认菜单文案（前端加载后会按 UI 语言刷新）；`{app}` 换成品牌显示名。
const TRAY_DEFAULT_SHOW: &str = "显示主窗口";
const TRAY_DEFAULT_HIDE: &str = "隐藏";
pub(crate) const TRAY_DEFAULT_EXIT: &str = "退出 {app}";

/// 前端下发的托盘菜单文案缓存；菜单刷新时按主窗口可见性选用 show / hide。
#[derive(Clone)]
pub(crate) struct TrayLabelCache {
    show: String,
    hide: String,
    exit: String,
}

fn tray_label_cache() -> &'static std::sync::Mutex<TrayLabelCache> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<TrayLabelCache>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| {
        std::sync::Mutex::new(TrayLabelCache {
            show: TRAY_DEFAULT_SHOW.into(),
            hide: TRAY_DEFAULT_HIDE.into(),
            exit: crate::brand::with_display_name(TRAY_DEFAULT_EXIT),
        })
    })
}

fn store_tray_labels(show: String, hide: String, exit: String) {
    if let Ok(mut guard) = tray_label_cache().lock() {
        guard.show = show;
        guard.hide = hide;
        guard.exit = exit;
    }
}

pub(crate) fn snapshot_tray_labels() -> TrayLabelCache {
    tray_label_cache()
        .lock()
        .map(|g| g.clone())
        .unwrap_or(TrayLabelCache {
            show: TRAY_DEFAULT_SHOW.into(),
            hide: TRAY_DEFAULT_HIDE.into(),
            exit: crate::brand::with_display_name(TRAY_DEFAULT_EXIT),
        })
}

fn main_window_is_visible(app: &tauri::AppHandle) -> bool {
    super::window_workspace::any_workspace_window_visible(app)
}

/// 从托盘恢复主窗口：显示 + 取消最小化 + 聚焦，并刷新菜单为「隐藏」。
pub(crate) fn restore_main_window_from_tray(app: &tauri::AppHandle) {
    // 岛形态下「恢复窗口」就是把岛弹出来；显示/隐藏菜单仍按窗口可见性刷新。
    if !super::window_form::reveal_island(app) {
        super::window_workspace::reveal_workspace_windows(app);
    }
    let _ = super::tray_presence::refresh_menu_after_visibility_change(app);
}

/// 隐藏主窗口到托盘，并刷新菜单为「显示主窗口」。
fn hide_main_window_to_tray(app: &tauri::AppHandle) {
    super::window_workspace::hide_workspace_windows(app);
    let _ = super::tray_presence::refresh_menu_after_visibility_change(app);
}

/// 托盘右键菜单：可见 →「隐藏」，已收起 →「显示主窗口」（Linux 恒为后者，见 window_reshow）；另有「退出」。
fn build_tray_menu(
    app: &tauri::AppHandle,
    labels: &TrayLabelCache,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};
    let toggle_label = if super::window_reshow::tray_toggle_hides(main_window_is_visible(app)) {
        labels.hide.as_str()
    } else {
        labels.show.as_str()
    };
    let toggle_item = MenuItem::with_id(app, TRAY_MENU_TOGGLE, toggle_label, true, None::<&str>)?;
    let exit_item = MenuItem::with_id(app, TRAY_MENU_EXIT, &labels.exit, true, None::<&str>)?;
    Menu::with_items(app, &[&toggle_item, &exit_item])
}

/// 在事件循环线程调度托盘创建 / 菜单刷新。
fn schedule_main_tray(
    app: &tauri::AppHandle,
    show_label: String,
    hide_label: String,
    exit_label: String,
) -> tauri::Result<()> {
    store_tray_labels(show_label, hide_label, exit_label);
    let app_for_build = app.clone();
    app.run_on_main_thread(move || {
        let labels = snapshot_tray_labels();
        if let Err(e) = ensure_main_tray_on_main_thread(&app_for_build, &labels) {
            tracing::error!("failed to ensure tray icon: {e}");
        }
    })
}

/// 主线程：托盘已存在则更新菜单，否则新建。供 setup / 命令共用。
pub(crate) fn ensure_main_tray_on_main_thread(
    app: &tauri::AppHandle,
    labels: &TrayLabelCache,
) -> tauri::Result<()> {
    let menu = build_tray_menu(app, labels)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
        return Ok(());
    }
    build_main_tray(app, menu)?;
    Ok(())
}

/// 进程启动时安装常驻托盘（setup 主线程直接调用，不依赖前端）。
///
/// 前端随后可用 [`window_ensure_tray`] 按 UI 语言刷新菜单文案；图标始终保留。
pub fn install_resident_tray(app: &tauri::AppHandle) {
    store_tray_labels(
        TRAY_DEFAULT_SHOW.into(),
        TRAY_DEFAULT_HIDE.into(),
        crate::brand::with_display_name(TRAY_DEFAULT_EXIT),
    );
    let labels = snapshot_tray_labels();
    if let Err(e) = ensure_main_tray_on_main_thread(app, &labels) {
        tracing::error!("failed to install resident tray at startup: {e}");
    }
}

/// 创建（或刷新菜单）常驻托盘图标。前端在壳层挂载、以及 UI 语言切换后调用。
///
/// - 主窗口可见：右键第一项为 `hide_label`（隐藏到托盘）。
/// - 主窗口已收起：右键第一项为 `show_label`（显示主窗口）。
/// - 菜单 `exit_label`：退出应用。
#[tauri::command]
#[specta::specta]
pub fn window_ensure_tray(
    app: tauri::AppHandle,
    show_label: String,
    hide_label: String,
    exit_label: String,
) -> CommandResult<()> {
    const OP: &str = "window_ensure_tray";
    schedule_main_tray(&app, show_label, hide_label, exit_label)
        .map_err(|e| step_err(OP, "run_on_main_thread", e))
}

/// 把主窗口隐藏到系统托盘（桌面右下角）。
///
/// 隐藏后刷新托盘菜单为「显示主窗口」，便于再从托盘恢复。系统没有托盘时改走托盘「退出」那条退出流程（见 `tray_presence`）。
#[tauri::command]
#[specta::specta]
pub fn window_hide_to_tray(
    app: tauri::AppHandle,
    window: Window,
    show_label: String,
    hide_label: String,
    exit_label: String,
) -> CommandResult<()> {
    const OP: &str = "window_hide_to_tray";

    store_tray_labels(show_label, hide_label, exit_label);
    let mode = super::tray_presence::park(&window).map_err(|e| step_err(OP, "hide", e))?;
    if mode == super::tray_presence::ParkMode::Exit {
        return Ok(());
    }
    let app_for_menu = app.clone();
    app.run_on_main_thread(move || {
        if let Err(e) = super::tray_presence::refresh_menu_after_visibility_change(&app_for_menu) {
            tracing::error!("failed to refresh tray menu after hide: {e}");
        }
    })
    .map_err(|e| step_err(OP, "run_on_main_thread", e))
}

/// 构建主窗口托盘图标（菜单 + 事件回调）。只在主线程、且托盘尚不存在时调用。
fn build_main_tray(
    app: &tauri::AppHandle,
    menu: tauri::menu::Menu<tauri::Wry>,
) -> tauri::Result<()> {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(crate::product::DISPLAY_NAME)
        .on_menu_event(|app, event| match event.id().as_ref() {
            TRAY_MENU_TOGGLE => {
                if super::window_reshow::tray_toggle_hides(main_window_is_visible(app)) {
                    hide_main_window_to_tray(app);
                } else {
                    restore_main_window_from_tray(app);
                }
            }
            TRAY_MENU_EXIT => super::tray_exit::request_tray_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                // 左键：隐藏态恢复窗口；已显示则聚焦。
                restore_main_window_from_tray(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    crate::brand::apply_tray_tooltip(&builder.build(app)?);
    Ok(())
}

/// 退出整个应用（所有窗口 + 宿主进程）。
///
/// 与 [`window_close`] 的区别：`window_close` 只关闭调用方窗口；本命令用于
/// 「关闭主窗口 = 退出应用」的用户选择，显式结束进程（触发 sidecar 停止等
/// 既有退出清理逻辑）。
#[tauri::command]
#[specta::specta]
pub fn app_exit(app: tauri::AppHandle) -> CommandResult<()> {
    super::window_form::leave_island_before_exit(&app);
    exit_with(&app, crate::crash::ExitReason::UserExit);
    Ok(())
}

/// 把窗口切到登录尺寸 `width × height`（逻辑像素）并居中；该尺寸只作初始与下限，
/// 可缩放 / 最大化（0007）。[`window_unlock_size`] 解除。收起前记下全屏 / 最大化，
/// 解锁时还原（0029，见 `window_login_restore`）。缩小必须先清掉当前 min/max：
/// 主界面下限（1100×600）大于登录尺寸时，先 `set_size` 会被卡住。
#[tauri::command]
#[specta::specta]
pub fn window_lock_size(window: Window, width: f64, height: f64) -> CommandResult<()> {
    const OP: &str = "window_lock_size";
    let size = Size::Logical(LogicalSize { width, height });
    trace_window_geometry(&window, PHASE_LOCK_BEFORE);
    let fullscreen = window
        .is_fullscreen()
        .map_err(|e| step_err(OP, "is_fullscreen", e))?;
    if fullscreen {
        window
            .set_fullscreen(false)
            .map_err(|e| step_err(OP, "set_fullscreen", e))?;
    }
    let maximized = window
        .is_maximized()
        .map_err(|e| step_err(OP, "is_maximized", e))?;
    super::window_login_restore::remember(window.label(), fullscreen, maximized);
    if maximized {
        window
            .unmaximize()
            .map_err(|e| step_err(OP, "unmaximize", e))?;
    }
    window
        .set_min_size(None::<Size>)
        .map_err(|e| step_err(OP, "clear_min_size", e))?;
    window
        .set_max_size(None::<Size>)
        .map_err(|e| step_err(OP, "clear_max_size", e))?;
    window
        .set_size(size)
        .map_err(|e| step_err(OP, "set_size", e))?;
    let rules = super::window_login_restore::login_window_constraints(width, height);
    window
        .set_min_size(Some(Size::Logical(rules.min)))
        .map_err(|e| step_err(OP, "set_min_size", e))?;
    window
        .set_max_size(rules.max.map(Size::Logical))
        .map_err(|e| step_err(OP, "set_max_size", e))?;
    window
        .set_resizable(rules.resizable)
        .map_err(|e| step_err(OP, "set_resizable", e))?;
    window.center().map_err(|e| step_err(OP, "center", e))?;
    trace_window_geometry(&window, PHASE_LOCK_AFTER);
    Ok(())
}

/// 解除 [`window_lock_size`] 的锁定，恢复 resizable，把最小尺寸设为 `min_w × min_h`，
/// 再还原锁定前的全屏 / 最大化。不主动 `set_size`，避免进入主界面时再跳变一次。
#[tauri::command]
#[specta::specta]
pub fn window_unlock_size(
    window: Window,
    width: f64,
    height: f64,
    min_w: f64,
    min_h: f64,
) -> CommandResult<()> {
    const OP: &str = "window_unlock_size";
    let _ = (width, height);
    let expanded = super::window_login_restore::take(window.label());
    window
        .set_resizable(true)
        .map_err(|e| step_err(OP, "set_resizable", e))?;
    window
        .set_min_size(Some(Size::Logical(LogicalSize {
            width: min_w,
            height: min_h,
        })))
        .map_err(|e| step_err(OP, "set_min_size", e))?;
    window
        .set_max_size(None::<Size>)
        .map_err(|e| step_err(OP, "set_max_size", e))?;
    super::window_login_restore::apply(&window, expanded).map_err(|(s, e)| step_err(OP, s, e))?;
    trace_window_geometry(&window, PHASE_UNLOCK_AFTER);
    Ok(())
}

/// 查询当前窗口的 OS 原生主题（`"light"` / `"dark"`）。
///
/// **为什么不用 `matchMedia("(prefers-color-scheme: dark)")`**：那是 WebView
/// 对该媒体查询的自行实现，在 Tauri 场景下"跟随系统"的可靠性完全取决于
/// WebView2/WKWebView 版本对系统主题变化的感知时机，前端侧曾出现过初始值
/// 与系统实际主题不一致、或系统切换后长期不刷新的问题。本命令改为直接读取
/// `tauri::Window::theme()`——Tauri 对窗口句柄解析出的**系统级**主题（Windows
/// 走 `DwmGetWindowAttribute` / 注册表 `AppsUseLightTheme`），与 setup 阶段
/// 首帧套毛玻璃背景用的是同一数据源（见 `app_lifecycle::setup_app` 的 `main_window.theme()`），
/// 语义上与"系统当前是否为暗色"完全对齐。
///
/// 系统主题切换的**持续**感知见 `app_lifecycle::on_window_event` ->
/// `WindowEvent::ThemeChanged` -> `events::SYSTEM_THEME_CHANGED` 转发；
/// 本命令只负责"当前值"的一次性查询（前端启动 / 用户切回"跟随系统"时调用）。
#[tauri::command]
#[specta::specta]
pub fn window_get_system_theme(window: Window) -> CommandResult<String> {
    const OP: &str = "window_get_system_theme";
    let theme = window.theme().map_err(|e| op_err(OP, e))?;
    Ok(theme_wire_value(theme).to_string())
}

/// `tauri::Theme` → 前端 wire 值（`"light"` / `"dark"`）的唯一映射点。
///
/// Tauri 的 `Theme` 枚举当前只有 `Light` / `Dark` 两个变体，但标注为
/// `#[non_exhaustive]`；用 `_ => "light"` 兜底而非逐一匹配，防止上游新增
/// 变体时编译失败——回落"light"与"未知即当作非暗色"的产品语义一致。
pub(crate) fn theme_wire_value(theme: tauri::Theme) -> &'static str {
    match theme {
        tauri::Theme::Dark => "dark",
        _ => "light",
    }
}

// ── 系统级窗口毛玻璃背景 ──────────────────────────────────────────────
// 平台实现、Windows 前提检测与 HRESULT 校验见 `commands::window_backdrop`。
pub(crate) use super::window_backdrop::{
    apply as apply_window_backdrop, reapply as reapply_window_backdrop,
};

/// 按 App 主题（`dark`）与「窗口背景」档位（`style`：`clear|soft|solid`，缺省沿用上次，
/// 见 `window_backdrop_style`）刷新系统级毛玻璃背景。失败不打断主题切换，返回结构化诊断；
/// `applied=false` 时前端切实色兜底。Win11 22523+ 检查 DWM HRESULT，Acrylic 失败真实走 Mica。
/// 收 `Window` 而非 `WebviewWindow`：挂着浏览器标签子 webview 时后者解析失败（见 `window_backdrop`）。
#[tauri::command]
#[specta::specta]
pub fn window_set_backdrop(
    window: Window,
    dark: bool,
    style: Option<String>,
) -> CommandResult<super::window_backdrop::WindowBackdropStatus> {
    super::window_backdrop_style::remember(style.as_deref());
    crate::screenshot::note_theme_dark(dark);
    let status = super::window_backdrop::apply(&window, dark);
    super::window_backdrop::trace(&status);
    Ok(status)
}
