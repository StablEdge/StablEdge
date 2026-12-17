//! 按键、文字输入与提交（照 `OverlayStage.tsx` 的键盘规则与 `OverlayTextInput.tsx` 的输入框行为）。
//!
//! 有文字在输入时，键盘归文字框：Enter 落定、Esc 放弃这段文字（不取消截图）、Ctrl+Z 丢掉这段文字、
//! 退格删字、C 只是打字；没有文字在输入时照覆盖层快捷键处理。

use super::{Effect, ScreenInfo, Stage};
use crate::screenshot::engine::annotation::TextDraft;
use crate::screenshot::engine::geometry::{is_empty_rect, Point};
use crate::screenshot::engine::input::Key;
use crate::screenshot::engine::tools::text_font_px;

impl Stage {
    /// 这块屏上输入中的文字。
    pub(crate) fn text_on(&self, screen: usize) -> Option<&TextDraft> {
        self.annotations
            .text()
            .filter(|_| self.claimed == Some(screen))
    }

    /// 正在哪块屏上输入文字（平台层只在这时给那块屏的窗口开输入法）。
    pub(crate) fn editing_on(&self) -> Option<usize> {
        self.annotations.text().and(self.claimed)
    }

    pub(super) fn key(&mut self, key: Key) -> Vec<Effect> {
        if self.annotations.text().is_some() {
            return self.text_key(key);
        }
        match key {
            Key::Escape => vec![Effect::Cancel],
            Key::Enter => self.try_commit(),
            Key::Undo => self.undo(),
            Key::CopyColor => self.copy_color(),
            Key::Backspace => Vec::new(),
        }
    }

    fn text_key(&mut self, key: Key) -> Vec<Effect> {
        let changed = match key {
            Key::Escape => self.annotations.discard_text(),
            Key::Enter => self.annotations.commit_text(),
            Key::Undo => return self.undo(),
            Key::Backspace => self
                .annotations
                .text_mut()
                .is_some_and(TextDraft::backspace),
            // C 随后会以字符送来，打进文字里。
            Key::CopyColor => false,
        };
        if changed {
            vec![self.redraw_claimed()]
        } else {
            Vec::new()
        }
    }

    /// 打了一个字：有文字在输入就接上，否则不管。
    pub(super) fn type_char(&mut self, ch: char) -> Vec<Effect> {
        let typed = self
            .annotations
            .text_mut()
            .is_some_and(|draft| draft.push(ch));
        if typed {
            vec![self.redraw_claimed()]
        } else {
            Vec::new()
        }
    }

    /// 文字工具在选区里按下：在按下处开一个文字框，字号按本屏缩放、颜色取当前颜色。
    pub(super) fn open_text(
        &mut self,
        screen: usize,
        info: ScreenInfo,
        point: Point,
    ) -> Vec<Effect> {
        let font_px = text_font_px(info.scale);
        self.annotations.open_text(point, self.ink, font_px);
        vec![Effect::Redraw(screen)]
    }

    /// Enter / 双击选区 / 完成按钮：有非空选区、没在拖动、不在提交中时提交；还在输入的文字也算进去。
    pub(super) fn try_commit(&mut self) -> Vec<Effect> {
        if self.busy || self.gesture.is_some() {
            return Vec::new();
        }
        let (Some(screen), Some(rect)) = (self.claimed, self.selection) else {
            return Vec::new();
        };
        if is_empty_rect(rect) {
            return Vec::new();
        }
        self.annotations.commit_text();
        self.busy = true;
        self.commit_failed = false;
        vec![Effect::Commit { screen, rect }, Effect::RedrawAll]
    }
}
