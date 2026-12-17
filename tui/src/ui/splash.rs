//! 启动等宿主的这一屏（设计稿 §15）：大号像素 logo 播「连接中」，下面一行灰字按阶段换；
//! 失败 logo 变灰，下面换成错误卡片，按 R 重试。300 ms 内连上的不播动画。

use std::time::Duration;

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::pixel::PixelLogo;
use super::{centered, hints, status};
use crate::app::{App, Screen};
use crate::text::wrap_plain;
use crate::theme::logo::{self, Grid, BIG_H, BIG_W};
use crate::theme::Tone;

/// 这么快就连上的不播动画。
const SKIP_ANIMATION: Duration = Duration::from_millis(300);
const CARD_WIDTH: u16 = 64;
/// 错误卡片最少占几行（含上下边框）；说明长时按折行后的行数加高。
const CARD_HEIGHT: u16 = 4;
/// 卡片左右边框各占一格，上下边框各占一行。
const CARD_BORDERS: u16 = 2;
/// 卡片底下留给最底下提示行的行数。
const HINT_ROWS: u16 = 1;
/// 文案的语言键。
const RETRY_HINT: &str = "tui:status.retryHint";
const TEXT_TITLE: &str = "tui:common.appTitle";

/// 大 logo（不能画像素时换成粗体字），横向居中画在 `y` 行。
pub fn big_logo(frame: &mut Frame, app: &App, y: u16, grid: &Grid) {
    let area = frame.area();
    let theme = app.theme;
    if theme.pixels() && area.width >= BIG_W {
        let rect = Rect::new(area.width.saturating_sub(BIG_W) / 2, y, BIG_W, BIG_H);
        frame.render_widget(
            PixelLogo {
                grid,
                theme,
                base: None,
            },
            rect,
        );
    } else {
        let line = Line::from(Span::styled(t!(TEXT_TITLE), theme.bold(Tone::Strong)));
        frame.render_widget(
            Paragraph::new(line).centered(),
            Rect::new(0, y + 1, area.width, 1),
        );
    }
}

pub fn draw(frame: &mut Frame, app: &App) {
    let Screen::Splash(splash) = &app.screen else {
        return;
    };
    let theme = app.theme;
    let g = theme.glyphs();
    let area = frame.area();
    let state = match &splash.failed {
        Some(_) => Span::styled(
            format!("{} {}", g.fail, t!("tui:status.notConnected")),
            theme.fg(Tone::Danger),
        ),
        None => Span::styled(
            format!("{} {}", g.dot, t!("tui:status.connecting")),
            theme.fg(Tone::Accent),
        ),
    };
    status::startup_bar(frame, app, Rect::new(0, 0, area.width, 1), vec![state]);
    let card_width = CARD_WIDTH.min(area.width);
    let reason_lines = splash
        .failed
        .as_deref()
        .map(|reason| card_lines(reason, card_width))
        .unwrap_or_default();
    let card_height = card_height(reason_lines.len());
    let top = (area.height.saturating_sub(BIG_H + 2 + card_height) / 3).max(2);
    let elapsed = splash.started.elapsed();
    let grid = match &splash.failed {
        Some(_) => logo::still(true),
        None if theme.animates() && elapsed >= SKIP_ANIMATION => {
            let n = elapsed.saturating_sub(SKIP_ANIMATION).as_millis() / logo::FRAME.as_millis();
            logo::startup(n as usize)
        }
        None => logo::still(false),
    };
    big_logo(frame, app, top, &grid);
    let below = top.saturating_add(BIG_H + 1);
    match &splash.failed {
        None => {
            let line = Line::from(Span::styled(splash.phase.text(), theme.fg(Tone::Muted)));
            frame.render_widget(
                Paragraph::new(line).centered(),
                Rect::new(0, below, area.width, 1),
            );
        }
        Some(_) => {
            let room = area.height.saturating_sub(below + HINT_ROWS);
            let rest = Rect::new(0, below, area.width, room);
            let card = centered(rest, card_width, card_height);
            let card = Rect { y: below, ..card };
            let block = theme
                .bordered(Tone::Danger)
                .title(Span::styled(
                    format!(" {} {} ", g.fail, t!("tui:status.notConnected")),
                    theme.bold(Tone::Danger),
                ))
                .title_bottom(Span::styled(
                    format!(" {} ", t!(RETRY_HINT)),
                    theme.fg(Tone::Subtle),
                ));
            let lines: Vec<Line> = reason_lines
                .into_iter()
                .map(|line| Line::from(Span::styled(line, theme.fg(Tone::Strong))))
                .collect();
            frame.render_widget(Paragraph::new(lines).block(block), card);
        }
    }
    if super::hint_visible(area) {
        let line = hints(
            &theme,
            &[("Ctrl+C", "tui:common.keys.quit")],
            None,
            area.width,
        );
        frame.render_widget(
            Paragraph::new(line),
            Rect::new(0, area.height.saturating_sub(1), area.width, 1),
        );
    }
}

/// 错误说明按卡片内宽折行（CJK 算两格，说明里的换行照留）；宽度只剩边框时不折。
fn card_lines(reason: &str, card_width: u16) -> Vec<String> {
    let inner = usize::from(card_width.saturating_sub(CARD_BORDERS));
    if inner == 0 {
        return Vec::new();
    }
    wrap_plain(reason.trim(), inner)
}

/// 卡片高度：折行后的行数加上下边框，不少于 [`CARD_HEIGHT`]。
fn card_height(lines: usize) -> u16 {
    let lines = u16::try_from(lines).unwrap_or(u16::MAX);
    lines.saturating_add(CARD_BORDERS).max(CARD_HEIGHT)
}

#[cfg(test)]
#[path = "splash_tests.rs"]
mod tests;
