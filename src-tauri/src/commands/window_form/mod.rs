//! 窗口形态：工作区 / 岛。
//!
//! 「岛」不是第二个窗口，而是主窗口本身变形：缩成一颗置顶、不进任务栏的小球
//! （orb），单击展开为带完整对话界面的胶囊（capsule），双击回到工作区。这样 React
//! 树、zustand 状态、在途流式、语音会话全部原地保留，不需要跨窗口同步。
//!
//! 本模块只负责窗口几何与属性；前端按 [`AppForm`] 切换渲染根。形态也是进程级事实
//! （[`current`]），`agent_browser::service::user_page` 据此决定 `target="user"` 指向
//! 内嵌浏览器还是用户的系统浏览器。
//! 几何约定：岛的锚点是小球**右下角**的物理像素坐标；orb ↔ capsule 切换时锚点不动，
//! 胶囊向左上生长，并夹紧在锚点所在显示器的工作区内。
//!
//! # 为什么全模块用 [`Window`] 而不是 `WebviewWindow`
//!
//! `WebviewWindow` 作为命令参数注入时，Tauri 会要求「该窗口挂着的每个 webview 的 label
//! 都等于窗口自己的 label」（`Window::is_webview_window`）。而编辑工作区的浏览器标签是
//! 通过 `Window::add_child` 挂进**主窗口**的子 webview（`browser-tab-<uuid>`），所以用户
//! 一旦打开过任意一个浏览器标签，主窗口就不再满足这个条件，本域所有命令都会以
//! `current webview is not a WebviewWindow` 注入失败——表现为点岛图标只闪一下、进不了岛。
//!
//! `Window` 的注入没有这个前提，且窗口几何 API（尺寸 / 位置 / 置顶 / 阴影 / 原生句柄）
//! 本来就都在 `Window` 上，`WebviewWindow` 只是转发，因此改用 `Window` 没有任何能力损失。
mod backdrop;
mod chrome;
mod geometry;
mod placement;
mod reveal;
mod spaces;
use crate::commands::error::{CommandResult, SerializableError};
use backdrop::{clear as clear_backdrop, restore as restore_backdrop};
pub(crate) use backdrop::{set_rounded_corners, suppressed as backdrop_suppressed};
use placement::{apply_island_geometry, read_anchor};
pub(crate) use reveal::{bring_main_to_front, reveal_island};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Mutex;
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, Position, Size, Window};

/// `window_form` 域的错误码。
pub mod codes {
    /// 窗口几何 / 属性操作失败；`message` 形如 `"<op>.<step>: <tauri error>"`。
    pub const OP_FAILED: &str = "WINDOW_FORM_OP_FAILED";
}

/// 小球窗口边长（逻辑像素）的缺省值。
///
/// 是球体本体（`island.css` 的 `--sd-island-orb-ball`，52px）的 2 倍：球体光晕向外扩到约
/// 两倍球径，窗口再小会把光晕直接切断。改球径时这里要同步。
pub const ORB_SIZE: f64 = 112.0;
/// 胶囊宽度（逻辑像素）的缺省值。
pub const CAPSULE_WIDTH: f64 = 460.0;
/// 胶囊高度（逻辑像素）的缺省值。
pub const CAPSULE_HEIGHT: f64 = 680.0;

/// 岛的尺寸（逻辑像素）。
///
/// 真相源在前端偏好「岛尺寸」（`island.size` → `islandPrefs.ts` 的尺寸表），进岛时随
/// [`WindowSetFormRequest`] 下发；宿主只负责夹紧到可用区间并记住，供后续 orb ↔ capsule
/// 切换复用。`orb` 是窗口边长，必须 ≥ 2 × 球体直径，否则光晕被窗口边缘切断。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IslandSize {
    pub orb: f64,
    pub capsule_width: f64,
    pub capsule_height: f64,
}

impl IslandSize {
    pub const DEFAULT: Self = Self {
        orb: ORB_SIZE,
        capsule_width: CAPSULE_WIDTH,
        capsule_height: CAPSULE_HEIGHT,
    };

    /// 夹紧到可用区间：偏好损坏 / 前端版本不一致时也不会缩成 0 或吃满屏幕。
    fn clamped(self) -> Self {
        Self {
            orb: clamp_finite(self.orb, 72.0, 220.0, ORB_SIZE),
            capsule_width: clamp_finite(self.capsule_width, 340.0, 760.0, CAPSULE_WIDTH),
            capsule_height: clamp_finite(self.capsule_height, 420.0, 1000.0, CAPSULE_HEIGHT),
        }
    }
}

fn clamp_finite(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

/// 当前运行形态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AppForm {
    /// 完整工作区窗口。
    Workspace,
    /// 桌面岛：置顶小球 / 胶囊。
    Island,
}

/// 岛形态下的布局。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum IslandLayout {
    Orb,
    Capsule,
    /// 小球 + 从它旁边滑出的提示条（收起后有新回复 / 待处理）。窗口横向长出一个提示条。
    Hint,
}

/// 提示条摆在小球的哪一侧。
///
/// 默认左侧（窗口只向左长，小球屏幕位置不动）；小球贴屏幕左边缘放不下时改成右侧，
/// 由宿主按工作区算出来（见 `geometry::place_hint`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum HintSide {
    Left,
    Right,
}

/// 物理像素点（锚点）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PhysicalPoint {
    pub x: i32,
    pub y: i32,
}

/// `window_set_form` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowSetFormRequest {
    pub form: AppForm,
    /// 进岛时希望使用的锚点（上次记住的位置）；缺省落在当前显示器工作区右下角。
    #[serde(default)]
    pub anchor: Option<PhysicalPoint>,
    /// 进岛时希望使用的尺寸（设置页「岛尺寸」）；缺省沿用上次 / 内置默认。
    #[serde(default)]
    pub size: Option<IslandSize>,
}

/// 形态快照；前端据此渲染并持久化锚点。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowFormState {
    pub form: AppForm,
    pub layout: IslandLayout,
    /// 岛形态下小球右下角的物理坐标；工作区形态为 `None`。
    pub anchor: Option<PhysicalPoint>,
    pub orb_size: f64,
    pub capsule_width: f64,
    pub capsule_height: f64,
    /// 提示条朝向；只在 `layout == Hint` 时有意义，其余布局恒为 `Left`。
    pub hint_side: HintSide,
}

const FORM_WORKSPACE: u8 = 0;
const FORM_ISLAND: u8 = 1;
static FORM: AtomicU8 = AtomicU8::new(FORM_WORKSPACE);
static LAYOUT: Mutex<IslandLayout> = Mutex::new(IslandLayout::Orb);
static HINT_SIDE: Mutex<HintSide> = Mutex::new(HintSide::Left);
static SIZE: Mutex<IslandSize> = Mutex::new(IslandSize::DEFAULT);

/// 进岛前的工作区几何，出岛时原样还原。
#[derive(Debug, Clone, Copy)]
struct SavedWorkspace {
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    maximized: bool,
}
static SAVED_WORKSPACE: Mutex<Option<SavedWorkspace>> = Mutex::new(None);

/// 当前形态（进程级事实，供 agent_browser 等非窗口模块读取）。
pub fn current() -> AppForm {
    match FORM.load(Ordering::Relaxed) {
        FORM_ISLAND => AppForm::Island,
        _ => AppForm::Workspace,
    }
}

fn set_current(form: AppForm) {
    let raw = match form {
        AppForm::Workspace => FORM_WORKSPACE,
        AppForm::Island => FORM_ISLAND,
    };
    FORM.store(raw, Ordering::Relaxed);
}

fn layout() -> IslandLayout {
    LAYOUT.lock().map(|l| *l).unwrap_or(IslandLayout::Orb)
}

fn set_layout(layout: IslandLayout) {
    if let Ok(mut guard) = LAYOUT.lock() {
        *guard = layout;
    }
}

fn hint_side() -> HintSide {
    HINT_SIDE.lock().map(|s| *s).unwrap_or(HintSide::Left)
}

fn set_hint_side(side: HintSide) {
    if let Ok(mut guard) = HINT_SIDE.lock() {
        *guard = side;
    }
}

fn size() -> IslandSize {
    SIZE.lock().map(|s| *s).unwrap_or(IslandSize::DEFAULT)
}

fn set_size(size: IslandSize) {
    if let Ok(mut guard) = SIZE.lock() {
        *guard = size.clamped();
    }
}

fn step_err(op: &'static str, step: &'static str, e: tauri::Error) -> SerializableError {
    SerializableError::new(codes::OP_FAILED, format!("{op}.{step}: {e}"))
}

fn state_snapshot(window: &Window) -> WindowFormState {
    let form = current();
    let size = size();
    WindowFormState {
        form,
        layout: layout(),
        anchor: match form {
            AppForm::Island => read_anchor(window),
            AppForm::Workspace => None,
        },
        orb_size: size.orb,
        capsule_width: size.capsule_width,
        capsule_height: size.capsule_height,
        hint_side: hint_side(),
    }
}

/// 主窗口配置里的最小尺寸（出岛时还原；避免在这里复制 1100×600 常量）。
fn configured_min_size(window: &Window) -> Option<LogicalSize<f64>> {
    let config = window.config();
    let cfg = config
        .app
        .windows
        .iter()
        .find(|w| w.label == window.label())?;
    Some(LogicalSize::new(cfg.min_width?, cfg.min_height?))
}

fn enter_island(window: &Window, anchor: Option<PhysicalPoint>) -> CommandResult<()> {
    const OP: &str = "window_set_form.island";
    let maximized = window
        .is_maximized()
        .map_err(|e| step_err(OP, "is_maximized", e))?;
    if maximized {
        window
            .unmaximize()
            .map_err(|e| step_err(OP, "unmaximize", e))?;
    }
    let position = window
        .outer_position()
        .map_err(|e| step_err(OP, "outer_position", e))?;
    let size = window
        .outer_size()
        .map_err(|e| step_err(OP, "outer_size", e))?;
    if let Ok(mut saved) = SAVED_WORKSPACE.lock() {
        *saved = Some(SavedWorkspace {
            position,
            size,
            maximized,
        });
    }

    window
        .set_min_size(None::<Size>)
        .map_err(|e| step_err(OP, "set_min_size", e))?;
    window
        .set_max_size(None::<Size>)
        .map_err(|e| step_err(OP, "set_max_size", e))?;
    window
        .set_resizable(false)
        .map_err(|e| step_err(OP, "set_resizable", e))?;
    // 透明窗口的矩形阴影会在小球四周露出一圈方框。
    let _ = window.set_shadow(false);
    // macOS：红绿灯与 titled 窗口背景会跟着缩进小球里，按下去。
    chrome::set_suppressed(window, true);
    clear_backdrop(window);
    set_rounded_corners(window, false);
    set_layout(IslandLayout::Orb);
    apply_island_geometry(OP, window, IslandLayout::Orb, anchor)?;
    window
        .set_always_on_top(true)
        .map_err(|e| step_err(OP, "set_always_on_top", e))?;
    window
        .set_skip_taskbar(true)
        .map_err(|e| step_err(OP, "set_skip_taskbar", e))?;
    spaces::enter(window);
    set_current(AppForm::Island);
    tracing::info!(target: "window_form", "entered island form");
    Ok(())
}

fn leave_island(window: &Window) -> CommandResult<()> {
    const OP: &str = "window_set_form.workspace";
    spaces::leave(window);
    window
        .set_always_on_top(false)
        .map_err(|e| step_err(OP, "set_always_on_top", e))?;
    window
        .set_skip_taskbar(false)
        .map_err(|e| step_err(OP, "set_skip_taskbar", e))?;
    window
        .set_resizable(true)
        .map_err(|e| step_err(OP, "set_resizable", e))?;
    if let Some(min) = configured_min_size(window) {
        window
            .set_min_size(Some(Size::Logical(min)))
            .map_err(|e| step_err(OP, "set_min_size", e))?;
    }
    let saved = SAVED_WORKSPACE.lock().ok().and_then(|mut s| s.take());
    if let Some(saved) = saved {
        window
            .set_size(Size::Physical(saved.size))
            .map_err(|e| step_err(OP, "set_size", e))?;
        window
            .set_position(Position::Physical(saved.position))
            .map_err(|e| step_err(OP, "set_position", e))?;
        if saved.maximized {
            window.maximize().map_err(|e| step_err(OP, "maximize", e))?;
        }
    } else if let Some(min) = configured_min_size(window) {
        window
            .set_size(Size::Logical(min))
            .map_err(|e| step_err(OP, "set_size", e))?;
        let _ = window.center();
    }
    let _ = window.set_shadow(true);
    chrome::set_suppressed(window, false);
    set_rounded_corners(window, false);
    // 先改形态再套毛玻璃：`apply_window_backdrop` 在「岛 + 小球」下会拒绝重套。
    set_layout(IslandLayout::Orb);
    set_current(AppForm::Workspace);
    restore_backdrop(window);
    tracing::info!(target: "window_form", "left island form");
    Ok(())
}

/// 退出 / 关闭前若处于岛形态，先还原工作区几何。
///
/// `tauri-plugin-window-state` 在退出时按窗口**当下**尺寸落盘；不先还原，下次启动会
/// 以小球尺寸恢复。`window_close` / `app_exit` 在真正关闭前调用。
pub(crate) fn leave_island_before_exit(app: &tauri::AppHandle) {
    if current() != AppForm::Island {
        return;
    }
    // 用 `get_window` 而不是 `get_webview_window`：后者要求窗口只挂着一个同名 webview，
    // 主窗口一旦开过内嵌浏览器标签就不满足，会拿不到窗口。见本模块顶部注释。
    let Some(window) = app.get_window(crate::ipc::constants::windows::MAIN) else {
        return;
    };
    if let Err(error) = leave_island(&window) {
        tracing::warn!(target: "window_form", code = %error.code, message = %error.message, "restore workspace geometry before exit failed");
    }
}

/// 切换形态（仅主窗口）。幂等：已处于目标形态时只返回快照。
// 本模块的命令一律收 `Window`：浏览器标签经 `Window::add_child` 挂进主窗口后，
// Tauri 不再把主窗口解析成 `WebviewWindow`（"current webview is not a WebviewWindow"），
// 开过浏览器标签就再也进不了岛。锁值见 `injection_guard`。
#[tauri::command]
#[specta::specta]
pub fn window_set_form(
    window: Window,
    request: WindowSetFormRequest,
) -> CommandResult<WindowFormState> {
    crate::commands::window_workspace::require_island_host(window.label())?;
    if current() != request.form {
        match request.form {
            AppForm::Island => {
                // 尺寸要在几何生效前落定：`enter_island` 直接按它摆放小球。
                if let Some(size) = request.size {
                    set_size(size);
                }
                enter_island(&window, request.anchor)?
            }
            AppForm::Workspace => leave_island(&window)?,
        }
    }
    Ok(state_snapshot(&window))
}

/// 岛形态下切换 orb / capsule / hint；锚点（小球右下角）不动。工作区形态下调用为 no-op。
/// 胶囊和工作区一样铺系统毛玻璃，小球与提示条则必须全透明：收小球时先撤毛玻璃再缩窗口，
/// 撑胶囊时先撑窗口再套，两边都不让磨砂矩形在错误的尺寸上多停一帧。
#[tauri::command]
#[specta::specta]
pub fn window_set_island_layout(
    window: Window,
    layout: IslandLayout,
) -> CommandResult<WindowFormState> {
    const OP: &str = "window_set_island_layout";
    if current() == AppForm::Island && layout != self::layout() {
        let anchor = read_anchor(&window);
        if layout != IslandLayout::Capsule {
            clear_backdrop(&window);
            set_rounded_corners(&window, false);
        }
        set_layout(layout);
        apply_island_geometry(OP, &window, layout, anchor)?;
        if layout == IslandLayout::Capsule {
            set_rounded_corners(&window, true);
            restore_backdrop(&window);
        }
    }
    Ok(state_snapshot(&window))
}

/// 岛胶囊的系统毛玻璃开关。
///
/// 收起胶囊时前端会先关掉它再播退出动画：Acrylic 是窗口级效果，CSS 淡出压不住，
/// 不先关的话胶囊淡出后会留下一块磨砂矩形，直到 `window_set_island_layout` 缩回小球。
/// 只在「岛 + 胶囊」下生效；其它状态一律 no-op，免得把小球糊成方块。
#[tauri::command]
#[specta::specta]
pub fn window_set_island_backdrop(window: Window, enabled: bool) -> CommandResult<()> {
    if current() != AppForm::Island || layout() != IslandLayout::Capsule {
        return Ok(());
    }
    if enabled {
        restore_backdrop(&window);
    } else {
        clear_backdrop(&window);
    }
    Ok(())
}

/// 读取当前形态快照（拖拽结束后前端用它拿最新锚点）。
#[tauri::command]
#[specta::specta]
pub fn window_get_form(window: Window) -> CommandResult<WindowFormState> {
    Ok(state_snapshot(&window))
}

#[cfg(test)]
mod injection_guard;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_flag_round_trips() {
        set_current(AppForm::Island);
        assert_eq!(current(), AppForm::Island);
        set_current(AppForm::Workspace);
        assert_eq!(current(), AppForm::Workspace);
    }

    #[test]
    fn size_is_clamped_into_usable_range() {
        let huge = IslandSize {
            orb: 5000.0,
            capsule_width: 5000.0,
            capsule_height: 5000.0,
        }
        .clamped();
        assert_eq!(
            (huge.orb, huge.capsule_width, huge.capsule_height),
            (220.0, 760.0, 1000.0)
        );
        let tiny = IslandSize {
            orb: 1.0,
            capsule_width: 1.0,
            capsule_height: 1.0,
        }
        .clamped();
        assert_eq!(
            (tiny.orb, tiny.capsule_width, tiny.capsule_height),
            (72.0, 340.0, 420.0)
        );
    }

    #[test]
    fn non_finite_size_falls_back_to_default() {
        let broken = IslandSize {
            orb: f64::NAN,
            capsule_width: f64::INFINITY,
            capsule_height: f64::NEG_INFINITY,
        }
        .clamped();
        assert_eq!(broken, IslandSize::DEFAULT);
    }
}
