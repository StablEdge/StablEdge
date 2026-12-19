//! 覆盖层在主线程上的会话状态：各屏窗口、冻结帧、框选状态机。只住在主线程的线程局部里。
//!
//! AppKit 可能在处理中途同步回调视图（重入，比如 `display` 里调 drawRect），所以借用一律用
//! `try_borrow_mut`，借不到就不做；状态机给出的副作用在放开借用之后才执行（`effects.rs`）。

use std::cell::RefCell;
use std::path::PathBuf;

use objc2::rc::Retained;
use objc2_core_graphics::CGContext;
use tauri::AppHandle;

use super::super::capture::Layout;
use super::draw;
use super::effects;
use super::export::{self, Exported};
use super::frame::Frame;
use super::text::Text;
use super::view::OverlayView;
use super::window::OverlayWindow;
use crate::screen_capture::Monitor;
use crate::screenshot::engine::geometry::{Point, Rect};
use crate::screenshot::engine::input::Input;
use crate::screenshot::engine::magnifier;
use crate::screenshot::engine::mosaic::ColorCache;
use crate::screenshot::engine::palette::Palette;
use crate::screenshot::engine::press::CursorKind;
use crate::screenshot::engine::scene::{self, SceneContext};
use crate::screenshot::engine::state::Stage;

/// 一块屏的覆盖窗口及其冻结帧、马赛克缓存。
pub(super) struct Screen {
    pub(super) window: Retained<OverlayWindow>,
    pub(super) view: Retained<OverlayView>,
    pub(super) layout: Layout,
    pub(super) monitor: Monitor,
    pub(super) frame: Frame,
    pub(super) mosaic_cache: RefCell<ColorCache>,
}

pub(super) struct Ui {
    pub(super) app: AppHandle,
    pub(super) session_id: String,
    pub(super) user_root: PathBuf,
    pub(super) palette: &'static Palette,
    pub(super) locale: &'static str,
    pub(super) text: Text,
    pub(super) stage: Stage,
    pub(super) screens: Vec<Screen>,
    /// 当前该显示的指针（cursorUpdate 时按它恢复）。
    pub(super) cursor: CursorKind,
    /// 哪块屏的视图接着输入法（只在打文字时有）。
    pub(super) ime_screen: Option<usize>,
    /// 输入法组字中、还没上屏的文字（画在插入点处，带下划线）。
    pub(super) marked: String,
    /// 每个一次性定时器的代号：重起同一个定时器时旧的到点作废（同 Windows `SetTimer` 同号覆盖）。
    pub(super) timer_seq: u64,
    pub(super) timers: Vec<((usize, crate::screenshot::engine::input::Timer), u64)>,
}

impl Ui {
    fn scene_context<'a>(&'a self, screen: &'a Screen) -> SceneContext<'a> {
        SceneContext {
            palette: self.palette,
            locale: self.locale,
            measure: &self.text,
            pixels: screen.frame.pixels(),
            mosaic_cache: &screen.mosaic_cache,
        }
    }

    pub(super) fn views(&self) -> Vec<Retained<OverlayView>> {
        self.screens
            .iter()
            .map(|screen| screen.view.clone())
            .collect()
    }

    /// 画一屏（视图的 drawRect 里）：引擎的场景，再加输入法组字中的文字。
    fn paint(&self, index: usize, ctx: &CGContext) {
        let Some(screen) = self.screens.get(index) else {
            return;
        };
        let ops = scene::build(&self.stage, index, &self.scene_context(screen));
        draw::paint(ctx, &screen.frame, &self.text, &ops);
        if self.ime_screen != Some(index) || self.marked.is_empty() {
            return;
        }
        let caret = scene::text_caret(&self.stage, index, &self.text);
        if let (Some(caret), Some(draft)) = (caret, self.stage.text_on(index)) {
            self.text.draw_marked(
                &self.marked,
                caret.x + caret.width,
                (caret.y, caret.height),
                draft.font_px as f32,
                crate::screenshot::engine::constants::TEXT_FONT_WEIGHT,
                draft.ink.color(),
            );
        }
    }

    /// 把选区连同标注画成像素（编码交给 [`super::commit`] 放到别的线程）。
    fn export(&self, index: usize, rect: Rect) -> Result<Selection, String> {
        let screen = self.screens.get(index).ok_or("screenshot screen gone")?;
        let ops = scene::export(&self.stage, rect, &self.scene_context(screen));
        let image = export::render(&screen.frame, &self.text, rect, &ops)?;
        Ok(Selection {
            image,
            monitor: screen.monitor,
            app: self.app.clone(),
            session_id: self.session_id.clone(),
        })
    }
}

/// 导出好的选区像素，带上校验要用的显示器和所属会话。
pub(super) struct Selection {
    pub(super) image: Exported,
    pub(super) monitor: Monitor,
    pub(super) app: AppHandle,
    pub(super) session_id: String,
}

thread_local! {
    static UI: RefCell<Option<Ui>> = const { RefCell::new(None) };
}

pub(super) fn install(ui: Ui) {
    UI.with(|cell| *cell.borrow_mut() = Some(ui));
}

pub(super) fn uninstall() -> Option<Ui> {
    UI.with(|cell| cell.try_borrow_mut().ok().and_then(|mut slot| slot.take()))
}

/// 借用主线程的状态；没装、或正被外层借着（重入）时返回 `None`。
pub(super) fn with_ui<R>(f: impl FnOnce(&mut Ui) -> R) -> Option<R> {
    UI.with(|cell| {
        let mut slot = cell.try_borrow_mut().ok()?;
        slot.as_mut().map(f)
    })
}

/// 当前会话是不是 `session_id`。
pub(super) fn is_session(session_id: &str) -> bool {
    with_ui(|ui| ui.session_id == session_id).unwrap_or(false)
}

pub(super) fn paint(index: usize, ctx: &CGContext) {
    with_ui(|ui| ui.paint(index, ctx));
}

/// 一条输入交状态机，再执行副作用。文字框里的按下由平台层挡下（同 Windows 版）。
pub(super) fn dispatch(index: usize, input: Input) {
    let outcome = with_ui(|ui| {
        if index >= ui.screens.len() {
            return None;
        }
        let point = match input {
            Input::PointerDown { point, .. }
            | Input::PointerUp {
                point,
                button: crate::screenshot::engine::input::Button::Right,
            } => Some(point),
            _ => None,
        };
        if point.is_some_and(|point| scene::on_text_draft(&ui.stage, index, point, &ui.text)) {
            return Some(effects::outcome(ui, Vec::new()));
        }
        let effects = ui.stage.handle(index, input);
        Some(effects::outcome(ui, effects))
    })
    .flatten();
    if let Some(outcome) = outcome {
        effects::settle(outcome);
    }
}

/// 状态机之外的一步（补窗口快照、提交被拒）：拿到副作用后照常收尾。
pub(super) fn update(
    step: impl FnOnce(&mut Stage) -> Vec<crate::screenshot::engine::state::Effect>,
) {
    let outcome = with_ui(|ui| {
        let effects = step(&mut ui.stage);
        effects::outcome(ui, effects)
    });
    if let Some(outcome) = outcome {
        effects::settle(outcome);
    }
}

/// 第 `screen` 块屏冻结帧上 `point` 处的颜色（`#RRGGBB`）。
pub(super) fn color_hex(screen: usize, point: Point) -> Option<String> {
    with_ui(|ui| {
        let screen = ui.screens.get(screen)?;
        screen
            .frame
            .pixels()
            .pixel(point.x, point.y)
            .map(magnifier::hex)
    })
    .flatten()
}

/// 导出选区像素；状态借不到时返回 `None`。
pub(super) fn export_selection(screen: usize, rect: Rect) -> Option<Result<Selection, String>> {
    with_ui(|ui| ui.export(screen, rect))
}

/// 提交没成：退出提交中，显示失败提示。
pub(super) fn commit_rejected() {
    update(Stage::commit_failed);
}
