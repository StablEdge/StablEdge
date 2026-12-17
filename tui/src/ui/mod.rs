//! 画界面（设计稿 §1）：只读 [`App`] 的状态，按屏分派。所有颜色从 theme 取。
//! 非 Full 字形档在出帧前把歧义宽度符号折成 ASCII（[`ascii_fold`]），免得老控制台画宽吞字；
//! 兼容显示再按保守宽度逐格检查（[`legacy_cells`]）。Linux 纯文字控制台最后按字体覆盖逐格换字
//! （[`vt_cells`]），界面语言退成英文时顶部给说明（[`vt_notice`]）。

mod ascii_fold;
mod blocks;
mod cards;
mod chat;
mod composer;
pub mod focus;
mod harness_bar;
mod harness_card;
mod help;
mod legacy_cells;
/// 登录页：只有团队版有（StablEdge Me 不编，me-strip [strip]）。
#[cfg(not(feature = "me"))]
mod login;
pub mod markdown;
mod old_gui;
mod overlays;
mod pixel;
mod qr;
#[cfg(test)]
mod resize_tests;
mod sidebar;
mod splash;
mod status;
mod todo_bar;
mod vt_cells;
mod vt_font_hint;
mod vt_notice;
mod welcome;
pub use overlays::oauth_wants_qr;
pub use qr::{forget_probe as forget_qr_probe, needs_probe as qr_needs_probe};
pub use qr::{record_probe as record_qr_probe, PROBE_GLYPH as QR_PROBE_GLYPH};
pub use vt_notice::wide_text_notice as vt_wide_text_notice;

use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use crate::app::{App, Screen};
use crate::commands::desc_text;
use crate::i18n::tf;
use crate::text::{truncate, width};
use crate::theme::{GlyphSet, Theme, Tone};

/// 窄于这么多列或矮于这么多行时只显示一行「窗口太小」（[`too_small`]）。
pub const MIN_COLS: u16 = 60;
pub const MIN_ROWS: u16 = 10;
/// 矮于这个高度藏掉快捷键提示行。
const HINT_MIN_HEIGHT: u16 = 20;
const KEY_TOO_SMALL: &str = "tui:window.tooSmall";

pub fn draw(frame: &mut Frame, app: &mut App) {
    draw_screen(frame, app);
    let profile = app.theme.profile;
    let buf = frame.buffer_mut();
    // 浮层压住宽字符后半格时的残影：两种模式都处理。
    legacy_cells::split_wide(buf);
    let depth = app.theme.depth;
    let code = |cell: &ratatui::buffer::Cell| qr::is_code_cell(cell, depth);
    match app.theme.glyph_set {
        GlyphSet::Full => {}
        // console 档只在确认是 Linux 内核虚拟终端时才有：字体有的照画，没有的逐格换。
        GlyphSet::Console => match crate::term::vt::font() {
            Some(font) => vt_cells::fit(buf, font),
            None => ascii_fold::fold(buf, code),
        },
        GlyphSet::Basic | GlyphSet::Ascii => ascii_fold::fold(buf, code),
    }
    if profile.conservative_width() {
        legacy_cells::fit(buf, profile.wide_ambiguous, code);
    }
}

fn draw_screen(frame: &mut Frame, app: &mut App) {
    let area = frame.area();
    frame.render_widget(Clear, area);
    if area.width < MIN_COLS || area.height < MIN_ROWS {
        return too_small(frame, &app.theme, area);
    }
    match &app.screen {
        Screen::Splash(_) => splash::draw(frame, app),
        #[cfg(not(feature = "me"))]
        Screen::Login(_) => login::draw(frame, app),
        // 对话屏自己在状态栏下面给语言提示让行。
        Screen::Chat => return chat::draw(frame, app),
        Screen::OldGui => old_gui::draw(frame, app),
    }
    vt_notice::overlay_top(frame, &app.theme, area);
}

/// 窗口太小：只在正中一行说要拉到多大（放不下就截断）；0 行或 0 列时什么都不画。
fn too_small(frame: &mut Frame, theme: &Theme, area: Rect) {
    if area.is_empty() {
        return;
    }
    let cols = MIN_COLS.to_string();
    let rows = MIN_ROWS.to_string();
    let text = tf(KEY_TOO_SMALL, &[("cols", &cols), ("rows", &rows)]);
    let line = Line::from(Span::styled(
        truncate(&text, usize::from(area.width)),
        theme.fg(Tone::Warning),
    ));
    let y = area.y.saturating_add(area.height / 2);
    frame.render_widget(
        Paragraph::new(line).centered(),
        Rect::new(area.x, y, area.width, 1),
    );
}

/// 一段带样式的文字的显示宽度。
fn spans_width(spans: &[Span<'_>]) -> usize {
    spans.iter().map(|s| width(&s.content)).sum()
}

/// 快捷键提示行：键名稍亮、说明更暗；右端一句。键名和说明都可以直接写语言键
/// （`tui:` 开头），这里按当前语言取（[`desc_text`]）。
fn hints(
    theme: &Theme,
    pairs: &[(&str, &str)],
    right: Option<(&str, &str)>,
    w: u16,
) -> Line<'static> {
    let key = theme.bold(Tone::Muted);
    let desc = theme.fg(Tone::Subtle);
    let mut left: Vec<Span<'static>> = vec![Span::raw(" ")];
    for (i, (k, d)) in pairs.iter().enumerate() {
        if i > 0 {
            left.push(Span::raw("   "));
        }
        left.push(Span::styled(desc_text(k), key));
        if !d.is_empty() {
            left.push(Span::styled(format!(" {}", desc_text(d)), desc));
        }
    }
    let mut right_spans = Vec::new();
    if let Some((k, d)) = right {
        if !k.is_empty() {
            right_spans.push(Span::styled(format!("{} ", desc_text(k)), key));
        }
        right_spans.push(Span::styled(desc_text(d), desc));
        right_spans.push(Span::raw(" "));
    }
    let total = usize::from(w);
    // 放不下就从左边的末尾往前删。
    while spans_width(&left) + spans_width(&right_spans) + 1 > total && left.len() > 1 {
        left.pop();
    }
    // 左边删光了右端那句还放不下：把那句说明截短加省略号，不让行尾把它从半个词处切断。
    let over = (spans_width(&left) + spans_width(&right_spans) + 1).saturating_sub(total);
    if over > 0 {
        // 右端最后一段是补的空格，倒数第二段是说明。
        if let Some(text) = right_spans.iter_mut().rev().nth(1) {
            let keep = width(&text.content).saturating_sub(over);
            text.content = truncate(&text.content, keep).into();
        }
    }
    let gap = total.saturating_sub(spans_width(&left) + spans_width(&right_spans));
    left.push(Span::raw(" ".repeat(gap)));
    left.extend(right_spans);
    Line::from(left)
}

/// 居中放一个 `w × h` 的框。
fn centered(area: Rect, w: u16, h: u16) -> Rect {
    let w = w.min(area.width);
    let h = h.min(area.height);
    Rect::new(
        area.x.saturating_add(area.width.saturating_sub(w) / 2),
        area.y.saturating_add(area.height.saturating_sub(h) / 2),
        w,
        h,
    )
}

/// 整行铺满底色。
fn fill(line: Line<'static>, w: usize, style: Style) -> Line<'static> {
    let mut spans = line.spans;
    let used = spans_width(&spans);
    spans.push(Span::raw(" ".repeat(w.saturating_sub(used))));
    Line::from(spans).style(style)
}

/// `── 文字 ─────` 分隔线。
fn rule(theme: &Theme, text: &str, w: usize) -> Line<'static> {
    let h = theme.glyphs().hline;
    let lead = format!("{h}{h} ");
    let used = width(&lead) + width(text) + 1;
    Line::from(vec![
        Span::styled(lead, theme.fg(Tone::BorderDim)),
        Span::styled(text.to_owned(), theme.fg(Tone::Subtle)),
        Span::raw(" "),
        Span::styled(h.repeat(w.saturating_sub(used)), theme.fg(Tone::BorderDim)),
    ])
}

/// 现在第几帧 spinner（全局时钟，所有 spinner 同步转）。动效关掉时（兼容显示、
/// `STABLEDGE_TUI_REDUCED_MOTION=1`）固定显示一个圆点，不转。
fn spinner(theme: &Theme) -> &'static str {
    if !theme.motion_enabled() {
        return theme.glyphs().dot;
    }
    let frames = theme.glyphs().spinner;
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    let i = (ms / u128::from(theme.glyph_set.spinner_ms())) as usize % frames.len();
    frames[i]
}

/// 自己拼框线时用的四个角（左上、右上、左下、右下），跟符号集走。
fn corners(theme: &Theme) -> [&'static str; 4] {
    let set = theme
        .glyph_set
        .border()
        .1
        .unwrap_or(ratatui::symbols::border::ROUNDED);
    [
        set.top_left,
        set.top_right,
        set.bottom_left,
        set.bottom_right,
    ]
}

fn hint_visible(area: Rect) -> bool {
    area.height >= HINT_MIN_HEIGHT
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::{Depth, RenderProfile};

    fn theme(glyph_set: GlyphSet, profile: RenderProfile) -> Theme {
        Theme {
            depth: Depth::True,
            light: false,
            glyph_set,
            profile,
        }
    }

    #[test]
    fn spinner_is_static_when_motion_is_off() {
        let legacy = RenderProfile {
            legacy: true,
            ..RenderProfile::default()
        };
        let reduced = RenderProfile {
            reduce_motion: true,
            ..RenderProfile::default()
        };
        assert_eq!(spinner(&theme(GlyphSet::Basic, legacy)), "*");
        assert_eq!(spinner(&theme(GlyphSet::Full, reduced)), "●");
        let moving = theme(GlyphSet::Full, RenderProfile::default());
        assert!(GlyphSet::Full.glyphs().spinner.contains(&spinner(&moving)));
    }

    /// 右端那句比整行还长（80 列登录页，0.4.6-2 实测）：截短加省略号，整行不超宽。
    #[test]
    fn an_overlong_right_note_is_shortened_not_cut() {
        let note = "word ".repeat(30);
        let t = theme(GlyphSet::Full, RenderProfile::default());
        let line = hints(&t, &[("Ctrl+C", "")], Some(("", note.trim_end())), 80);
        let text: String = line.spans.iter().map(|s| s.content.as_ref()).collect();
        assert!(width(&text) <= 80, "{text:?}");
        assert!(text.trim_end().ends_with('…'), "{text:?}");
    }
}
