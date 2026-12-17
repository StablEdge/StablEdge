//! `/git`、`/branches` 两块面板：画法同 `/sync`（[`super::sync_panels_view::draw_view`]），面板给什么画什么。

use ratatui::layout::Rect;
use ratatui::Frame;

use crate::git_panel::GitOverlay;
use crate::theme::Theme;

/// 底边与提示行用的按键说明。
pub fn git_hints(theme: &Theme, panel: &GitOverlay) -> Vec<(String, String)> {
    panel.view(theme.glyphs()).hints
}

pub fn git_panel(frame: &mut Frame, theme: &Theme, panel: &GitOverlay, body: Rect) {
    super::sync_panels_view::draw_view(frame, theme, &panel.view(theme.glyphs()), body);
}
