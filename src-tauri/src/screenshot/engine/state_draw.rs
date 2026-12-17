//! 工具条按钮与撤销（照 `OverlayToolbar.tsx` 的按钮状态与 `OverlayStage.tsx` 的回调）。

use super::{Effect, Stage};
use crate::screenshot::engine::toolbar::ToolbarButton;
#[cfg(test)]
use crate::screenshot::engine::tools::{Brush, Ink, Tool};

impl Stage {
    /// 按钮能不能点：提交中全部禁用；没有标注时撤销禁用。
    pub(crate) fn button_enabled(&self, button: ToolbarButton) -> bool {
        if self.busy {
            return false;
        }
        button != ToolbarButton::Undo || self.annotations.any()
    }

    /// 测试看当前工具、颜色、笔触档；界面经 [`Self::button_active`] 读，不直接取。
    #[cfg(test)]
    pub(crate) fn tool(&self) -> Option<Tool> {
        self.tool
    }

    #[cfg(test)]
    pub(crate) fn ink(&self) -> Ink {
        self.ink
    }

    #[cfg(test)]
    pub(crate) fn brush(&self) -> Brush {
        self.brush
    }

    /// 按钮是不是按下态（当前工具、当前颜色、当前笔触档）。
    pub(crate) fn button_active(&self, button: ToolbarButton) -> bool {
        match button {
            ToolbarButton::Tool(tool) => self.tool == Some(tool),
            ToolbarButton::Ink(ink) => self.ink == ink,
            ToolbarButton::Brush(brush) => self.brush == brush,
            ToolbarButton::Undo | ToolbarButton::Cancel | ToolbarButton::Done => false,
        }
    }

    /// 读屏眼里按钮能不能点：可用，且没在拖动（拖动中 [`Self::invoke`] 不动，不能报成点成功）。
    pub(crate) fn invokable(&self, button: ToolbarButton) -> bool {
        self.gesture.is_none() && self.button_enabled(button)
    }

    /// 读屏、语音控制经无障碍接口“点”按钮：按钮正显示在这块屏的工具条上、没在拖动时，和鼠标点一样。
    pub(crate) fn invoke(&mut self, screen: usize, button: ToolbarButton) -> Vec<Effect> {
        let shown = self.toolbar_on(screen).is_some_and(|layout| {
            layout
                .buttons
                .iter()
                .any(|(candidate, _)| *candidate == button)
        });
        if !shown || self.gesture.is_some() {
            return Vec::new();
        }
        self.activate(screen, button)
    }

    /// 点了工具条上的按钮。
    pub(super) fn activate(&mut self, screen: usize, button: ToolbarButton) -> Vec<Effect> {
        if !self.button_enabled(button) {
            return Vec::new();
        }
        match button {
            // 再点一次当前工具就是放下工具（回到可移动选区）。换工具前先落定输入中的文字。
            ToolbarButton::Tool(tool) => {
                self.annotations.commit_text();
                self.tool = if self.tool == Some(tool) {
                    None
                } else {
                    Some(tool)
                };
                // 工具变了，下面那一行跟着变，按钮位置也可能变：悬停状态重来。
                self.hovered = None;
                self.tooltip_shown = false;
                vec![Effect::Redraw(screen)]
            }
            ToolbarButton::Undo => self.undo(),
            ToolbarButton::Cancel => vec![Effect::Cancel],
            ToolbarButton::Done => self.try_commit(),
            // 换颜色连输入中的文字一起换（点工具条不算“点别处”，不落定）。
            ToolbarButton::Ink(ink) => {
                self.ink = ink;
                if let Some(draft) = self.annotations.text_mut() {
                    draft.ink = ink;
                }
                vec![Effect::Redraw(screen)]
            }
            ToolbarButton::Brush(brush) => {
                if self.brush == brush {
                    return Vec::new();
                }
                self.brush = brush;
                vec![Effect::SaveBrush(brush), Effect::Redraw(screen)]
            }
        }
    }

    /// Ctrl+Z / 撤销按钮：先丢输入中的文字和正在画的一笔，再按后进先出撤销；提交中不动。
    pub(super) fn undo(&mut self) -> Vec<Effect> {
        if self.busy || !self.annotations.undo() {
            return Vec::new();
        }
        vec![self.redraw_claimed()]
    }
}
