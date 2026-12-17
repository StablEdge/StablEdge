//! `/recover`、`/reset-data` 两块面板：画法同 `/sync`（[`super::sync_panels_view::draw_view`]），面板给什么画什么。

use ratatui::layout::Rect;
use ratatui::Frame;

use crate::account_data::AccountDataOverlay;
use crate::theme::Theme;

/// 底边与提示行用的按键说明。
pub fn account_data_hints(theme: &Theme, panel: &AccountDataOverlay) -> Vec<(String, String)> {
    panel.view(theme.glyphs()).hints
}

pub fn account_data(frame: &mut Frame, theme: &Theme, panel: &AccountDataOverlay, body: Rect) {
    super::sync_panels_view::draw_view(frame, theme, &panel.view(theme.glyphs()), body);
}
