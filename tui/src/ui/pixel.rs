//! 像素 logo：一格字符上下各半个像素（▀ ▄ █），颜色由 theme 算，自己不计时。
//! 只写画布里有的格子：调用方给的区域可能超出画布（窗口被拉得很小时），超出的部分跳过。

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::text::Span;
use ratatui::widgets::Widget;

use crate::theme::logo::{Grid, Px};
use crate::theme::Theme;

pub struct PixelLogo<'a> {
    pub grid: &'a Grid,
    pub theme: Theme,
    /// 空的半格铺什么底（状态栏里是 surface）；`None` 不铺。
    pub base: Option<Color>,
}

/// 一个像素（或状态栏品牌符号）在这个主题下的颜色；单色终端为 `None`。
pub fn px_color(theme: &Theme, px: Px) -> Option<Color> {
    match px.toward {
        Some((to, pct)) => theme.mixed(px.tone, to, pct),
        None => theme.color(px.tone),
    }
}

/// 上下两个半格的颜色合成一格：字符和样式；两个都空时 `None`。`base` 是空半格铺的底。
pub fn half_cell(
    top: Option<Color>,
    bottom: Option<Color>,
    base: Option<Color>,
) -> Option<(&'static str, Style)> {
    let (symbol, fg, bg) = match (top, bottom) {
        (None, None) => return None,
        (Some(t), Some(b)) if t == b => ("█", t, base),
        (Some(t), None) => ("▀", t, base),
        (None, Some(b)) => ("▄", b, base),
        (Some(t), Some(b)) => ("▀", t, Some(b)),
    };
    let style = Style::default().fg(fg);
    Some((symbol, bg.map_or(style, |bg| style.bg(bg))))
}

/// 位图每两行合成一行 `Span`（空格写空格、不铺底），给要跟着对话流滚动的地方用（欢迎横幅）。
pub fn rows(grid: &Grid, theme: &Theme) -> Vec<Vec<Span<'static>>> {
    let color = |px: &Option<Px>| px.and_then(|p| px_color(theme, p));
    grid.chunks(2)
        .map(|pair| {
            (0..pair[0].len())
                .map(|x| {
                    let bottom = pair.get(1).map_or(&None, |r| &r[x]);
                    match half_cell(color(&pair[0][x]), color(bottom), None) {
                        Some((symbol, style)) => Span::styled(symbol, style),
                        None => Span::raw(" "),
                    }
                })
                .collect()
        })
        .collect()
}

impl Widget for PixelLogo<'_> {
    fn render(self, area: Rect, buf: &mut Buffer) {
        for (row, pair) in self.grid.chunks(2).enumerate() {
            let y = area.y.saturating_add(row as u16);
            if y >= area.bottom() {
                break;
            }
            for x in 0..pair[0].len().min(usize::from(area.width)) {
                let top = pair[0][x].and_then(|p| px_color(&self.theme, p));
                let bottom = pair
                    .get(1)
                    .and_then(|r| r[x])
                    .and_then(|p| px_color(&self.theme, p));
                let Some((symbol, style)) = half_cell(top, bottom, self.base) else {
                    continue;
                };
                if let Some(cell) = buf.cell_mut((area.x.saturating_add(x as u16), y)) {
                    cell.set_symbol(symbol).set_style(style);
                }
            }
        }
    }
}
