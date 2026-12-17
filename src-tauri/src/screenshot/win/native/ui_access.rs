//! `ui.rs` 的子模块：状态机处理完一下之后的收尾（指针、输入法跟着文字框换窗口、执行副作用），
//! 以及输入法和读屏（`ime.rs` / `uia.rs`）要的几处入口。直接用 `Ui` 的私有字段，借用规矩同 `ui.rs`：
//! 借不到（重入）就不做，系统调用一律在放开借用之后。

use windows::Win32::Foundation::HWND;

use super::{with_ui, Ui};
use crate::screenshot::engine::geometry::RectF;
use crate::screenshot::engine::i18n;
use crate::screenshot::engine::input::{Button, Input};
use crate::screenshot::engine::scene;
use crate::screenshot::engine::state::Effect;
use crate::screenshot::engine::toolbar::ToolbarButton;
use crate::screenshot::win::native::effects::apply;
use crate::screenshot::win::native::ime;

/// 输入法要从哪个窗口解开、接到哪个窗口上。
type ImeChange = (Option<HWND>, Option<HWND>);

/// 状态机这一下的结果，放开借用之后交 [`settle`] 执行。
pub(super) struct Outcome {
    effects: Vec<Effect>,
    windows: Vec<HWND>,
    ime: Option<ImeChange>,
}

impl Ui {
    /// 收下状态机给的副作用：记住指针形状，带上各屏窗口和输入法换窗口的要求。
    pub(super) fn outcome(&mut self, effects: Vec<Effect>) -> Outcome {
        for effect in &effects {
            if let Effect::SetCursor(kind) = effect {
                self.cursor = *kind;
            }
        }
        Outcome {
            windows: self.window_handles(),
            ime: self.ime_change(),
            effects,
        }
    }

    /// 按在输入中的文字框里（任一键按下、右键松开）：网页版输入框自己吃掉这一下，接着打、
    /// 不落定也不清选区。左键松开不拦：可能是别处拖过来的一笔，要照常收尾。
    pub(super) fn on_text_draft(&self, index: usize, input: &Input) -> bool {
        let point = match *input {
            Input::PointerDown { point, .. }
            | Input::PointerUp {
                point,
                button: Button::Right,
            } => point,
            _ => return false,
        };
        scene::on_text_draft(&self.stage, index, point, &self.gfx.text)
    }

    /// 输入法该跟着文字框换窗口时，返回要解开和要接上的窗口。
    fn ime_change(&mut self) -> Option<ImeChange> {
        let editing = self.stage.editing_on();
        if editing == self.ime_screen {
            return None;
        }
        let hwnd_of = |index: usize| self.screens.get(index).map(|screen| screen.hwnd);
        let change = (self.ime_screen.and_then(hwnd_of), editing.and_then(hwnd_of));
        self.ime_screen = editing;
        Some(change)
    }
}

/// 放开借用之后：输入法先跟着文字框换窗口，再执行副作用。
pub(super) fn settle(hwnd: HWND, outcome: Outcome) {
    if let Some((off, on)) = outcome.ime {
        ime::switch(off, on);
    }
    apply(hwnd, &outcome.windows, outcome.effects);
}

/// 输入法开始组字：把组字窗摆到这块屏文字框的插入点。
pub(in super::super) fn place_ime(hwnd: HWND) {
    let caret = with_ui(|ui| {
        let index = ui.index_of(hwnd)?;
        scene::text_caret(&ui.stage, index, &ui.gfx.text)
    })
    .flatten();
    if let Some(caret) = caret {
        ime::place(hwnd, caret);
    }
}

/// 工具条上正显示着的一个按钮（读屏用）。
pub(in super::super) struct ToolbarItem {
    pub(in super::super) button: ToolbarButton,
    /// 和悬停提示同一个名字（当前语言）。
    pub(in super::super) name: String,
    /// 屏幕物理像素坐标（UIA 要屏幕坐标，进程是每显示器 DPI 感知）。
    pub(in super::super) bounds: RectF,
    /// 能不能点：可用且没在拖动。
    pub(in super::super) enabled: bool,
    /// 按下态：当前工具、当前颜色、当前笔触档。
    pub(in super::super) active: bool,
}

/// 这扇窗口上工具条正显示着的按钮，按显示顺序；没有工具条或借不到时为空。
pub(in super::super) fn toolbar_items(hwnd: HWND) -> Vec<ToolbarItem> {
    with_ui(|ui| {
        let index = ui.index_of(hwnd)?;
        let layout = ui.stage.toolbar_on(index)?;
        let monitor = ui.screens[index].monitor;
        let (dx, dy) = (monitor.x as f32, monitor.y as f32);
        let items = layout
            .buttons
            .into_iter()
            .map(|(button, rect)| ToolbarItem {
                button,
                name: i18n::text(ui.locale, button.label_key(), &[]),
                bounds: RectF {
                    x: rect.x + dx,
                    y: rect.y + dy,
                    ..rect
                },
                enabled: ui.stage.invokable(button),
                active: ui.stage.button_active(button),
            })
            .collect();
        Some(items)
    })
    .flatten()
    .unwrap_or_default()
}

/// 读屏“点”了按钮（`WM_UIA_INVOKE` 回到消息循环后）：和鼠标点一样交状态机。投递之后按钮
/// 可能已经不显示或开始拖动，状态机自己会忽略；借不到（重入）时也不做。
pub(in super::super) fn invoke_button(hwnd: HWND, button: ToolbarButton) {
    let outcome = with_ui(|ui| {
        let index = ui.index_of(hwnd)?;
        let effects = ui.stage.invoke(index, button);
        Some(ui.outcome(effects))
    })
    .flatten();
    if let Some(outcome) = outcome {
        settle(hwnd, outcome);
    }
}
