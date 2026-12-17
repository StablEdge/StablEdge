//! 一次截图会话的状态机（移植 `stageModel.ts` + `useSelection.ts` + `OverlayStage.tsx` 的键鼠规则）。
//!
//! 所有屏共用一个 [`Stage`]，只在覆盖层的 UI 线程上用，不跨线程。多屏认领：某屏先按下左键就归它，
//! 其余屏清空、再压暗一层、不接左键；本屏选区没了（右键清掉、点一下没拖开）就放开认领。
//! 平台层把输入交给 [`Stage::handle`]，按返回的 [`Effect`] 重画、换指针、捕获鼠标、提交或取消。
//!
//! 按职责拆成子模块（子模块能直接用这里的私有字段）：`select` 框选手势与窗口吸附，`draw` 画标注与
//! 工具条按钮，`hover` 指针跟踪、悬停、放大镜与定时器，`text` 按键、文字输入与提交。

#[path = "state_draw.rs"]
mod draw;
#[path = "state_hover.rs"]
mod hover;
#[path = "state_select.rs"]
mod select;
#[path = "state_text.rs"]
mod text;

use super::annotation::Annotations;
use super::constants::HANDLE_HIT_CSS_PX;
use super::geometry::{clamp_point, Handle, Point, Rect, Size};
use super::input::{Button, Input, Timer};
use super::press::{CursorKind, PressContext};
use super::toolbar::{self, ToolbarButton, ToolbarLayout};
use super::tools::{Brush, Ink, Tool};

/// 一块屏的尺寸（物理像素）与缩放。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ScreenInfo {
    pub(crate) size: Size,
    pub(crate) scale: f32,
}

/// 平台层要执行的副作用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Effect {
    /// 重画这一屏。
    Redraw(usize),
    /// 重画所有屏（认领变化、提交中等）。
    RedrawAll,
    SetCursor(CursorKind),
    /// 拖动开始：捕获鼠标，拖出窗口也能收到移动和松开。
    CaptureMouse,
    ReleaseMouse,
    /// 导出这一屏的选区（连同标注）并提交；之后进入提交中，直到 [`Stage::commit_failed`]。
    Commit {
        screen: usize,
        rect: Rect,
    },
    /// 整次取消。
    Cancel,
    /// 把这屏冻结帧上 `point` 处像素的颜色以 `#RRGGBB` 文本放进剪贴板。
    CopyColor {
        screen: usize,
        point: Point,
    },
    /// 记住涂抹马赛克的笔触档，下次截图沿用。
    SaveBrush(Brush),
    /// 在这屏的窗口上起一次性定时器，到点交回 [`Input::Timer`]。
    StartTimer {
        screen: usize,
        timer: Timer,
        ms: u32,
    },
}

/// 当前手势。
#[derive(Debug, Clone, Copy)]
enum Gesture {
    /// 拉框；`snap`：按下前没有选区且能吸附，点一下没拖开就选中光标下的窗口。
    Create {
        start: Point,
        moved: bool,
        snap: bool,
    },
    Move {
        start: Point,
        rect: Rect,
    },
    Resize {
        handle: Handle,
        rect: Rect,
    },
    /// 正在画一笔标注（草稿在 `annotations` 里）。
    Draw,
    /// 在工具条上按下：松手时还在同一个按钮上才算点了它（和网页按钮一致）。
    Button(Option<ToolbarButton>),
}

pub(crate) struct Stage {
    screens: Vec<ScreenInfo>,
    /// 每屏截屏那一刻拍下的窗口外框（本屏坐标，Z 序从上到下）；`None` 表示这屏不吸附。
    windows: Vec<Option<Vec<Rect>>>,
    /// 认领了的屏；选区只会在这块屏上。
    claimed: Option<usize>,
    selection: Option<Rect>,
    gesture: Option<Gesture>,
    tool: Option<Tool>,
    ink: Ink,
    brush: Brush,
    annotations: Annotations,
    /// 最后一次指针位置（屏号 + 夹进屏内的点），放大镜、吸附高亮和丢捕获时的收尾用。
    pointer: Option<(usize, Point)>,
    /// 指针下的工具条按钮与它的悬停提示是否已到点显示。
    hovered: Option<ToolbarButton>,
    tooltip_shown: bool,
    /// 刚按 C 复制了颜色：信息条显示「已复制」，到点换回提示。
    copied: bool,
    /// 提交中：导出和交结果期间不接受新的框选、标注与右键。
    busy: bool,
    /// 上一次提交被宿主拒了：顶部显示失败提示，可以重提或取消。
    commit_failed: bool,
}

impl Stage {
    /// `brush` 是上次记住的笔触档；`windows` 按屏给吸附用的窗口外框，缺的屏当不吸附。
    pub(crate) fn new(
        screens: Vec<ScreenInfo>,
        brush: Brush,
        windows: Vec<Option<Vec<Rect>>>,
    ) -> Self {
        Self {
            screens,
            windows,
            claimed: None,
            selection: None,
            gesture: None,
            tool: None,
            ink: Ink::default(),
            brush,
            annotations: Annotations::default(),
            pointer: None,
            hovered: None,
            tooltip_shown: false,
            copied: false,
            busy: false,
            commit_failed: false,
        }
    }

    pub(crate) fn screen(&self, index: usize) -> Option<ScreenInfo> {
        self.screens.get(index).copied()
    }

    /// 这块屏上的选区。
    pub(crate) fn selection_on(&self, screen: usize) -> Option<Rect> {
        self.selection.filter(|_| self.claimed == Some(screen))
    }

    /// 别的屏已认领。
    pub(crate) fn inactive(&self, screen: usize) -> bool {
        self.claimed.is_some_and(|claimed| claimed != screen)
    }

    /// 没有任何手势（顶部选区提示只在这时显示）。
    pub(crate) fn idle(&self) -> bool {
        self.gesture.is_none()
    }

    /// 画手柄：拖选区、拉框时不画，拖手柄和画标注时照画。
    pub(crate) fn handles_shown(&self) -> bool {
        !matches!(
            self.gesture,
            Some(Gesture::Create { .. } | Gesture::Move { .. })
        )
    }

    pub(crate) fn annotations(&self) -> &Annotations {
        &self.annotations
    }

    pub(crate) fn commit_failed_shown(&self) -> bool {
        self.commit_failed
    }

    /// 宿主拒了这次提交：退出提交中，显示失败提示。
    pub(crate) fn commit_failed(&mut self) -> Vec<Effect> {
        self.busy = false;
        self.commit_failed = true;
        vec![Effect::RedrawAll]
    }

    /// 这屏的工具条：有选区且没在框选、移动、拖手柄时显示（画标注时照显示）。
    pub(crate) fn toolbar_on(&self, screen: usize) -> Option<ToolbarLayout> {
        let selection = self.selection_on(screen)?;
        if matches!(
            self.gesture,
            Some(Gesture::Create { .. } | Gesture::Move { .. } | Gesture::Resize { .. })
        ) {
            return None;
        }
        let info = self.screen(screen)?;
        Some(toolbar::layout(selection, self.tool, info.scale, info.size))
    }

    pub(crate) fn handle(&mut self, screen: usize, input: Input) -> Vec<Effect> {
        let Some(info) = self.screen(screen) else {
            return Vec::new();
        };
        match input {
            Input::PointerDown {
                point,
                button: Button::Left,
            } => self.press(screen, info, clamp_point(point, info.size)),
            Input::PointerDown {
                button: Button::Right,
                ..
            } => Vec::new(),
            Input::PointerMove { point } => {
                self.pointer_moved(screen, info, clamp_point(point, info.size))
            }
            Input::PointerUp {
                point,
                button: Button::Left,
            } => self.release(screen, info, clamp_point(point, info.size)),
            Input::PointerUp {
                point,
                button: Button::Right,
            } => self.right_click(screen, clamp_point(point, info.size)),
            Input::DoubleClick { point } => {
                self.double_click(screen, info, clamp_point(point, info.size))
            }
            Input::Key(key) => self.key(key),
            Input::Char(ch) => self.type_char(ch),
            Input::Close => vec![Effect::Cancel],
            Input::CaptureLost => self.capture_lost(),
            Input::Timer(timer) => self.timer_fired(screen, timer),
        }
    }

    fn press_context(&self, screen: usize, info: ScreenInfo) -> PressContext {
        PressContext {
            selection: self.selection_on(screen),
            tool: self.tool,
            annotated: self.annotations.any(),
            tolerance: HANDLE_HIT_CSS_PX * info.scale,
        }
    }

    /// 右键：提交中、落在工具条上时忽略；有文字在输入只落定文字（网页版输入框上的右键什么都不做）；
    /// 本屏有选区就连同标注、工具一起清掉，没有就整次取消。
    fn right_click(&mut self, screen: usize, point: Point) -> Vec<Effect> {
        if self.busy {
            return Vec::new();
        }
        if self
            .toolbar_on(screen)
            .is_some_and(|layout| layout.contains(point))
        {
            return Vec::new();
        }
        if self.annotations.commit_text() {
            // 重画文字所在（有选区）的那块屏，右键可能点在另一块屏上。
            return vec![self.redraw_claimed()];
        }
        if self.selection_on(screen).is_none() {
            return vec![Effect::Cancel];
        }
        self.selection = None;
        self.gesture = None;
        self.claimed = None;
        self.tool = None;
        self.annotations.reset();
        self.hovered = None;
        self.tooltip_shown = false;
        vec![Effect::ReleaseMouse, Effect::RedrawAll]
    }

    /// 重画认领了的屏（没有认领时全部）。
    fn redraw_claimed(&self) -> Effect {
        self.claimed.map_or(Effect::RedrawAll, Effect::Redraw)
    }
}

/// 追加副作用，重复的重画不重复加。
fn push_unique(effects: &mut Vec<Effect>, effect: Effect) {
    if !effects.contains(&effect) {
        effects.push(effect);
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
#[cfg(test)]
#[path = "state_text_tests.rs"]
mod text_tests;
#[cfg(test)]
#[path = "state_tools_tests.rs"]
mod tools_tests;
