//! 对话区滚动：按键（PgUp / PgDn、Shift+↑↓、Ctrl+Home / Ctrl+End）和鼠标滚轮。
//!
//! 判定写成纯函数（[`key_scroll`]、[`wheel_route`]），单测见 `scroll_tests.rs`；
//! `App` 上的方法只负责把结果落到 `transcript.scroll`。

use std::time::{Duration, Instant};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseEvent, MouseEventKind};

use super::{App, Overlay};
use crate::focus::Stage;
use crate::i18n::t;
use crate::term::mouse::SELECT_TEXT_KEY;
use crate::transcript::Transcript;

/// 滚轮每格滚几行。
pub const WHEEL_LINES: usize = 3;
/// Shift+↑ / Shift+↓ 每次滚几行。
pub const LINE_STEP: usize = 1;
/// 「到顶」先记一个足够大的数，渲染时按实际行数收回到最大可滚值。
const TOP: usize = usize::MAX / 2;
/// 启动后这句提示显示多久（比普通一次性提示长，免得刚进对话屏就错过）。
const MOUSE_HINT_FOR: Duration = Duration::from_secs(5);

/// 对话区怎么滚。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scroll {
    /// 往上（更早的内容）翻几行。
    Up(usize),
    /// 往下（更新的内容）翻几行。
    Down(usize),
    Top,
    Bottom,
}

/// 滚轮落到哪：此刻盖着的浮层是什么样的。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverlayKind {
    /// 没有浮层：滚对话区。
    None,
    /// 列表浮层（模型、模式、手机、「/」、专注选择）：滚轮当 ↑ / ↓。
    List,
    /// 没有列表的浮层（帮助、专注里写要求）：滚轮忽略。
    Static,
}

/// 一格滚轮的去向。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wheel {
    Chat(Scroll),
    /// 当成这个键交给浮层。
    Key(KeyCode),
    Ignore,
}

/// 这个键是不是滚动键；`page` 是对话区一页的行数。
/// 输入框空着时不带 Ctrl 的 Home / End 也滚（有字时留给输入框挪光标）。
/// 不带修饰键的 ↑ / ↓ 不在这里：仍归输入框翻历史。
pub fn key_scroll(key: &KeyEvent, page: usize, editor_empty: bool) -> Option<Scroll> {
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    let shift = key.modifiers.contains(KeyModifiers::SHIFT);
    match key.code {
        KeyCode::PageUp => Some(Scroll::Up(page)),
        KeyCode::PageDown => Some(Scroll::Down(page)),
        KeyCode::Up if shift && !ctrl => Some(Scroll::Up(LINE_STEP)),
        KeyCode::Down if shift && !ctrl => Some(Scroll::Down(LINE_STEP)),
        KeyCode::Home if ctrl || editor_empty => Some(Scroll::Top),
        KeyCode::End if ctrl || editor_empty => Some(Scroll::Bottom),
        _ => None,
    }
}

/// 一格滚轮交给谁。点击、拖动、横向滚动一律忽略。
pub fn wheel_route(kind: MouseEventKind, overlay: OverlayKind) -> Wheel {
    let up = match kind {
        MouseEventKind::ScrollUp => true,
        MouseEventKind::ScrollDown => false,
        _ => return Wheel::Ignore,
    };
    match overlay {
        OverlayKind::None if up => Wheel::Chat(Scroll::Up(WHEEL_LINES)),
        OverlayKind::None => Wheel::Chat(Scroll::Down(WHEEL_LINES)),
        OverlayKind::List if up => Wheel::Key(KeyCode::Up),
        OverlayKind::List => Wheel::Key(KeyCode::Down),
        OverlayKind::Static => Wheel::Ignore,
    }
}

/// 浮层归类（滚轮用）。
pub fn overlay_kind(overlay: Option<&Overlay>) -> OverlayKind {
    match overlay {
        None => OverlayKind::None,
        Some(Overlay::Help | Overlay::OAuth(_) | Overlay::ThreadsManage(_)) => OverlayKind::Static,
        #[cfg(not(feature = "me"))]
        Some(Overlay::Team(_) | Overlay::AuditNotice(_)) => OverlayKind::Static,
        Some(Overlay::Focus(panel)) if panel.stage == Stage::Requirement => OverlayKind::Static,
        Some(Overlay::Secret(_)) => OverlayKind::Static,
        Some(
            Overlay::Model(_)
            | Overlay::Mode(_)
            | Overlay::Mobile(_)
            | Overlay::Slash(_)
            | Overlay::Focus(_)
            | Overlay::Manage(_)
            | Overlay::Connect(_)
            | Overlay::SyncPanels(_)
            | Overlay::Git(_)
            | Overlay::AccountData(_)
            | Overlay::Memory(_),
        ) => OverlayKind::List,
        #[cfg(feature = "me")]
        Some(Overlay::MeModels(_)) => OverlayKind::List,
    }
}

/// 把滚动落到对话流上（最大值在渲染时按实际行数收回，见 `ui/chat.rs`）。
pub fn apply(transcript: &mut Transcript, scroll: Scroll) {
    match scroll {
        Scroll::Up(n) => transcript.scroll = transcript.scroll.saturating_add(n).min(TOP),
        Scroll::Down(n) => transcript.scroll = transcript.scroll.saturating_sub(n),
        Scroll::Top => transcript.scroll = TOP,
        Scroll::Bottom => {
            transcript.scroll = 0;
            transcript.unseen = false;
        }
    }
}

impl App {
    /// 滚动键；返回 true 表示处理了。
    pub(super) fn scroll_key(&mut self, key: KeyEvent) -> bool {
        let page = usize::from(self.page);
        match key_scroll(&key, page, self.editor.is_empty()) {
            Some(scroll) => {
                apply(&mut self.transcript, scroll);
                self.older_on_scroll(scroll);
                true
            }
            None => false,
        }
    }

    /// 鼠标：只认滚轮，只在对话屏。
    pub(super) fn on_mouse(&mut self, mouse: MouseEvent) {
        if !matches!(self.screen, super::Screen::Chat) {
            return;
        }
        match wheel_route(mouse.kind, overlay_kind(self.overlay.as_ref())) {
            Wheel::Chat(scroll) => {
                apply(&mut self.transcript, scroll);
                self.older_on_scroll(scroll);
            }
            Wheel::Key(code) => self.on_key(KeyEvent::new(code, KeyModifiers::NONE)),
            Wheel::Ignore => {}
        }
    }

    /// 开了鼠标上报时，每次启动进对话屏提示一次怎么选文字。
    pub(super) fn mouse_hint(&mut self) {
        if !self.mouse || self.mouse_hinted {
            return;
        }
        self.mouse_hinted = true;
        self.flash = Some((t(SELECT_TEXT_KEY), Instant::now() + MOUSE_HINT_FOR));
    }
}

#[cfg(test)]
#[path = "scroll_tests.rs"]
mod tests;
