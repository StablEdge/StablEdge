//! 覆盖层 UI 线程上的会话状态：各屏窗口、图形对象、框选状态机。只住在 UI 线程的线程局部里。
//!
//! 窗口过程经这里的函数读写状态。系统调用可能在处理中途再同步发消息进窗口过程（重入），所以借用
//! 一律用 `try_borrow_mut`，借不到就交默认处理；状态机给出的副作用在放开借用之后才执行（`effects.rs`）。
//! 输入法、读屏要的入口和收尾见子模块 `ui_access.rs`。

#[path = "ui_access.rs"]
mod access;

pub(super) use access::{invoke_button, place_ime, toolbar_items, ToolbarItem};

use std::cell::RefCell;
use std::path::PathBuf;

use tauri::AppHandle;
use windows::Win32::Foundation::HWND;

use super::d2d::{self, Canvas, Graphics};
use super::draw;
use super::effects::apply;
use super::export::{self, Exported};
use super::screen_window::ScreenWindow;
use super::window;
use crate::screen_capture::Monitor;
use crate::screenshot::engine::geometry::{Point, Rect};
use crate::screenshot::engine::input::Input;
use crate::screenshot::engine::magnifier;
use crate::screenshot::engine::palette::{self, Palette};
use crate::screenshot::engine::press::CursorKind;
use crate::screenshot::engine::scene::{self, SceneContext};
use crate::screenshot::engine::state::{ScreenInfo, Stage};
use crate::screenshot::engine::tools::Brush;

/// 会话里不随屏变的东西。
pub(super) struct UiConfig {
    pub(super) app: AppHandle,
    pub(super) session_id: String,
    pub(super) dark: bool,
    pub(super) locale: &'static str,
    pub(super) brush: Brush,
    pub(super) user_root: PathBuf,
}

pub(super) struct Ui {
    app: AppHandle,
    session_id: String,
    user_root: PathBuf,
    gfx: Graphics,
    palette: &'static Palette,
    locale: &'static str,
    stage: Stage,
    screens: Vec<ScreenWindow>,
    /// 当前该显示的指针（`WM_SETCURSOR` 时按它恢复）。
    cursor: CursorKind,
    /// 哪块屏的窗口接着输入法（只在打文字时有）。
    ime_screen: Option<usize>,
}

impl Ui {
    pub(super) fn new(config: UiConfig, gfx: Graphics, screens: Vec<ScreenWindow>) -> Self {
        let infos = screens
            .iter()
            .map(|screen| ScreenInfo {
                size: screen.size(),
                scale: screen.monitor.scale_factor,
            })
            .collect();
        Self {
            app: config.app,
            session_id: config.session_id,
            user_root: config.user_root,
            gfx,
            palette: palette::for_theme(config.dark),
            locale: config.locale,
            // 吸附用的窗口快照在现身之后补上（`set_windows`）。
            stage: Stage::new(infos, config.brush, Vec::new()),
            screens,
            cursor: CursorKind::Cross,
            ime_screen: None,
        }
    }

    pub(super) fn window_handles(&self) -> Vec<HWND> {
        self.screens.iter().map(|screen| screen.hwnd).collect()
    }

    fn index_of(&self, hwnd: HWND) -> Option<usize> {
        self.screens.iter().position(|screen| screen.hwnd == hwnd)
    }

    fn scene_context<'a>(&'a self, screen: &'a ScreenWindow) -> SceneContext<'a> {
        SceneContext {
            palette: self.palette,
            locale: self.locale,
            measure: &self.gfx.text,
            pixels: screen.pixels(),
            mosaic_cache: &screen.mosaic_cache,
        }
    }

    /// 画一屏；渲染目标丢了返回 `true`（调用方再要一次重画）。
    fn paint(&mut self, hwnd: HWND) -> bool {
        let Some(index) = self.index_of(hwnd) else {
            return false;
        };
        let ops = scene::build(
            &self.stage,
            index,
            &self.scene_context(&self.screens[index]),
        );
        let screen = &mut self.screens[index];
        let Some(surface) = screen.ensure_surface(&self.gfx) else {
            return false;
        };
        let canvas = Canvas {
            frame: &surface.frame,
            origin: (0, 0),
            brush: &surface.brush,
        };
        match draw::paint(&surface.target, &self.gfx, &canvas, &ops) {
            Ok(()) => false,
            Err(error) if d2d::is_target_lost(&error) => {
                screen.surface = None;
                true
            }
            Err(error) => {
                tracing::warn!(%error, "screenshot overlay not painted");
                false
            }
        }
    }

    /// 把选区连同标注画成像素（只做 Direct2D 那一步，编码交给 [`super::commit`] 放到别的线程）。
    fn export(&self, index: usize, rect: Rect) -> Result<Selection, String> {
        let screen = self.screens.get(index).ok_or("screenshot screen gone")?;
        let ops = scene::export(&self.stage, rect, &self.scene_context(screen));
        let image = export::render(&self.gfx, &screen.frame, screen.monitor.width, rect, &ops)?;
        Ok(Selection {
            image,
            monitor: screen.monitor,
            session_id: self.session_id.clone(),
        })
    }
}

/// 导出好的选区像素，带上校验要用的显示器和所属会话。
pub(super) struct Selection {
    pub(super) image: Exported,
    pub(super) monitor: Monitor,
    pub(super) session_id: String,
}

thread_local! {
    static UI: RefCell<Option<Ui>> = const { RefCell::new(None) };
}

pub(super) fn install(ui: Ui) {
    UI.with(|cell| *cell.borrow_mut() = Some(ui));
}

pub(super) fn uninstall() -> Option<Ui> {
    UI.with(|cell| cell.borrow_mut().take())
}

/// 借用本线程的状态；没装、或正被外层借着（重入）时返回 `None`。
fn with_ui<R>(f: impl FnOnce(&mut Ui) -> R) -> Option<R> {
    UI.with(|cell| {
        let mut slot = cell.try_borrow_mut().ok()?;
        slot.as_mut().map(f)
    })
}

pub(super) fn window_handles() -> Vec<HWND> {
    with_ui(|ui| ui.window_handles()).unwrap_or_default()
}

/// 各屏的窗口和显示器（顺序一致）。
pub(super) fn windows_and_monitors() -> Option<(Vec<HWND>, Vec<Monitor>)> {
    with_ui(|ui| {
        let monitors = ui.screens.iter().map(|screen| screen.monitor).collect();
        (ui.window_handles(), monitors)
    })
}

pub(super) fn monitor_of(hwnd: HWND) -> Option<Monitor> {
    with_ui(|ui| ui.index_of(hwnd).map(|index| ui.screens[index].monitor)).flatten()
}

/// `WM_SETCURSOR`：按状态恢复指针；状态借不到时返回 `false` 交默认处理。
pub(super) fn restore_cursor() -> bool {
    let Some(cursor) = with_ui(|ui| ui.cursor) else {
        return false;
    };
    window::set_cursor(cursor);
    true
}

pub(super) fn paint(hwnd: HWND) {
    if with_ui(|ui| ui.paint(hwnd)).unwrap_or(false) {
        window::invalidate(hwnd);
    }
}

/// 一条输入交状态机，再执行副作用。不是本会话的窗口、或正重入时返回 `false`。
pub(super) fn dispatch(hwnd: HWND, input: Input) -> bool {
    let outcome = with_ui(|ui| {
        let index = ui.index_of(hwnd)?;
        if ui.on_text_draft(index, &input) {
            return Some(ui.outcome(Vec::new()));
        }
        let effects = ui.stage.handle(index, input);
        Some(ui.outcome(effects))
    })
    .flatten();
    let Some(outcome) = outcome else {
        return false;
    };
    access::settle(hwnd, outcome);
    true
}

/// 补上吸附用的窗口快照（各屏顺序同窗口）。
pub(super) fn set_windows(snapshot: Vec<Option<Vec<Rect>>>) {
    let Some((effects, windows)) =
        with_ui(|ui| (ui.stage.set_windows(snapshot), ui.window_handles()))
    else {
        return;
    };
    let owner = windows.first().copied().unwrap_or_default();
    apply(owner, &windows, effects);
}

/// 第 `screen` 块屏冻结帧上 `point` 处的颜色（`#RRGGBB`）。
pub(super) fn color_hex(screen: usize, point: Point) -> Option<String> {
    with_ui(|ui| {
        let screen = ui.screens.get(screen)?;
        screen.pixels().pixel(point.x, point.y).map(magnifier::hex)
    })
    .flatten()
}

/// 当前账号的数据目录（记住笔触档用）。
pub(super) fn user_root() -> Option<PathBuf> {
    with_ui(|ui| ui.user_root.clone())
}

/// 导出选区像素；状态借不到时返回 `None`。
pub(super) fn export_selection(screen: usize, rect: Rect) -> Option<Result<Selection, String>> {
    with_ui(|ui| ui.export(screen, rect))
}

/// 当前会话（宿主句柄 + 会话 id）。
pub(super) fn session() -> Option<(AppHandle, String)> {
    with_ui(|ui| (ui.app.clone(), ui.session_id.clone()))
}

/// 第 `screen` 块屏的窗口（写剪贴板用它当主窗口）。
pub(super) fn window_of(screen: usize) -> Option<HWND> {
    with_ui(|ui| ui.screens.get(screen).map(|screen| screen.hwnd)).flatten()
}

/// 提交没成：退出提交中，显示失败提示。
pub(super) fn commit_rejected() {
    let Some((effects, windows)) = with_ui(|ui| (ui.stage.commit_failed(), ui.window_handles()))
    else {
        return;
    };
    let owner = windows.first().copied().unwrap_or_default();
    apply(owner, &windows, effects);
}
