//! 二维码字符画。矩阵由宿主编码（`mobile.pair.start` 的 `modules`、授权浮层的 `qr_modules`），
//! 终端没有二维码依赖。两种画法（[`Paint`]）：
//! - 半块：一个字符格画上下两个模块，行数减半。每格都是 ▄，上半模块靠底色、下半模块靠前景色：
//!   只要字体有 ▄ 这一个字形就行。中文 Windows 控制台默认的字体（新宋体）没有 ▀ 和 █ 的
//!   窄字形，会画成方框、扫不出来（11-29 实测），所以不用它们；
//! - 色块：一个模块占两格空格、只设底色，不依赖任何字形。ascii 符号集又不是 UTF-8 区域设置时用；
//!   老控制台配中文代码页（歧义宽度字符可能被画成全宽）先实测 ▄ 占几列（[`record_probe`]，
//!   `term::probe_glyph_width`）：一列就照样画半块，两列或测不出才用色块。
//!
//! Linux 纯文字控制台（console 符号集，`term::vt`）：字体里有 ▄ 才画半块，没有就画色块
//! （[`console_paint`]）；浅色用标准的白（[`CONSOLE_LIGHT`]）。
//!
//! 深浅两色写死成黑白，每一格都同时设前景和底色，不跟终端的前景、底色走：深色终端上也是
//! 「白底黑码」，扫码器才认。没有颜色（`NO_COLOR`）时也按 16 色黑白画：二维码是功能内容，
//! 不画就配不了对。四周静区先按规范的 [`QUIET`] 个模块，放不下再退到 [`QUIET_MIN`]（[`pick`]）。
//!
//! 出帧前的两道后处理都按 [`is_code_cell`] 跳过二维码的 ▄：非 full 符号集把方块折成 `#`
//! （`ui::ascii_fold`），兼容显示把可能画宽的字符换成 ASCII（`ui::legacy_cells::fit`）。
//! 实测一列宽时 ▄ 不会画宽；测出两列时这里本来就改用色块（只有空格）。

use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::OnceLock;

use ratatui::buffer::{Buffer, Cell};
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::widgets::Widget;

use crate::term::vt::{self, FontCoverage};
use crate::theme::{Depth, GlyphSet, Theme};

/// 静区宽度（模块数）：二维码规范要求四周 4 个模块。
pub const QUIET: usize = 4;
/// 地方不够时最少留的静区。
pub const QUIET_MIN: usize = 2;
/// 半块画法每一格都画它（见模块说明）。
const LOWER: &str = "▄";
/// 同一个字形，查 Linux 控制台字体覆盖时用。
const LOWER_CHAR: char = '▄';
const EMPTY: &str = " ";
/// 色块画法一个模块占几列（字符格大约高是宽的两倍，两格才接近正方形）。
const CELL_COLS: usize = 2;
/// 真彩色 / 256 色下的黑白。
const RGB_DARK: Color = Color::Rgb(0, 0, 0);
const RGB_LIGHT: Color = Color::Rgb(255, 255, 255);
const INDEXED_DARK: Color = Color::Indexed(16);
const INDEXED_LIGHT: Color = Color::Indexed(231);
/// Linux 纯文字控制台：浅色用标准的白（SGR 47，亮灰）。亮白底（SGR 107）内核控制台不一定认
/// （文字模式下底色那一位常被当作闪烁），不认就成了黑底、码是反的，扫不出来。
const CONSOLE_DARK: Color = Color::Black;
const CONSOLE_LIGHT: Color = Color::Gray;
/// 判断区域设置是不是 UTF-8 时依次看的变量（同 C 库的优先级）。
const LOCALE_VARS: [&str; 3] = ["LC_ALL", "LC_CTYPE", "LANG"];
/// 实测时写到屏上的字形（就是半块画法唯一用到的那个）。
pub const PROBE_GLYPH: &str = LOWER;
/// [`PROBED_COLS`] 里的「还没测」和「测不出」。
const UNMEASURED: u16 = 0;
const PROBE_FAILED: u16 = u16::MAX;
/// 老控制台里实测的 [`PROBE_GLYPH`] 宽度（列数）。窗口大小变了（换字体、字号会跟着变）就忘掉重测。
static PROBED_COLS: AtomicU16 = AtomicU16::new(UNMEASURED);

/// 实测出的 ▄ 宽度。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Probe {
    /// 还没测、或测不出来：按会画宽算。
    Unknown,
    Narrow,
    Wide,
}

/// 这一帧前要不要先测一次（只有老控制台配中文代码页才用得着，由调用方判断）。
pub fn needs_probe() -> bool {
    PROBED_COLS.load(Ordering::Relaxed) == UNMEASURED
}

/// 记下实测结果：光标前进了几列，`None` 为测不出。
pub fn record_probe(cols: Option<u16>) {
    let cols = cols.filter(|c| *c != UNMEASURED).unwrap_or(PROBE_FAILED);
    PROBED_COLS.store(cols, Ordering::Relaxed);
}

/// 窗口大小变了：下一次整屏重画前重测。
pub fn forget_probe() {
    PROBED_COLS.store(UNMEASURED, Ordering::Relaxed);
}

fn probe() -> Probe {
    classify(PROBED_COLS.load(Ordering::Relaxed))
}

fn classify(cols: u16) -> Probe {
    match cols {
        1 => Probe::Narrow,
        UNMEASURED | PROBE_FAILED => Probe::Unknown,
        _ => Probe::Wide,
    }
}

/// 画法。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Paint {
    HalfBlock,
    Cells,
}

/// 一种画法加静区宽度。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shape {
    pub paint: Paint,
    pub quiet: usize,
}

impl Shape {
    /// 边长 `n` 的矩阵画出来占几列几行（含静区）。
    pub fn size(self, n: usize) -> (u16, u16) {
        let side = n + self.quiet * 2;
        let (cols, rows) = match self.paint {
            Paint::HalfBlock => (side, side.div_ceil(2)),
            Paint::Cells => (side * CELL_COLS, side),
        };
        (clamp(cols), clamp(rows))
    }

    /// `w × h` 的地方放不放得下。
    pub fn fits(self, n: usize, w: u16, h: u16) -> bool {
        let (cols, rows) = self.size(n);
        cols <= w && rows <= h
    }
}

fn clamp(v: usize) -> u16 {
    u16::try_from(v).unwrap_or(u16::MAX)
}

/// 这个终端用哪种画法。
pub fn paint(theme: &Theme) -> Paint {
    if theme.glyph_set == GlyphSet::Console {
        return console_paint(vt::font());
    }
    paint_for(theme, utf8_locale(), probe())
}

/// Linux 纯文字控制台：字体里有 ▄ 才画半块；没有、或读不到字体，画色块（只用空格和底色）。
pub fn console_paint(font: Option<&FontCoverage>) -> Paint {
    if font.is_some_and(|font| font.covers(LOWER_CHAR)) {
        Paint::HalfBlock
    } else {
        Paint::Cells
    }
}

fn paint_for(theme: &Theme, utf8: bool, probe: Probe) -> Paint {
    let ascii_only = theme.glyph_set == GlyphSet::Ascii && !utf8;
    let wide = theme.profile.wide_ambiguous && probe != Probe::Narrow;
    if wide || ascii_only {
        Paint::Cells
    } else {
        Paint::HalfBlock
    }
}

/// 区域设置是不是 UTF-8（Windows 不看：那里 ascii 符号集只会是用户强制的）。
fn utf8_locale() -> bool {
    static UTF8: OnceLock<bool> = OnceLock::new();
    *UTF8.get_or_init(|| !cfg!(windows) && locale_is_utf8(|key| std::env::var(key).ok()))
}

fn locale_is_utf8(var: impl Fn(&str) -> Option<String>) -> bool {
    LOCALE_VARS
        .iter()
        .find_map(|key| var(key).filter(|v| !v.is_empty()))
        .is_some_and(|v| {
            let v = v.to_ascii_lowercase();
            v.contains("utf-8") || v.contains("utf8")
        })
}

/// 先试的和放不下时退的：同一画法，静区 4 → 2。
pub fn shapes(theme: &Theme) -> [Shape; 2] {
    let paint = paint(theme);
    [QUIET, QUIET_MIN].map(|quiet| Shape { paint, quiet })
}

/// `w × h` 里放得下的第一种（都放不下为 `None`）。
pub fn pick(theme: &Theme, n: usize, w: u16, h: u16) -> Option<Shape> {
    shapes(theme).into_iter().find(|s| s.fits(n, w, h))
}

/// 四周加 `quiet` 个模块的静区（浅色）。
pub fn padded(modules: &[Vec<bool>], quiet: usize) -> Vec<Vec<bool>> {
    let side = modules.len() + quiet * 2;
    let mut out = vec![vec![false; side]; side];
    for (y, row) in modules.iter().enumerate() {
        for (x, dark) in row.iter().enumerate() {
            out[y + quiet][x + quiet] = *dark;
        }
    }
    out
}

/// 半块画法每一格的（上半深不深，下半深不深），含静区。总行数是奇数时最后一行下半格按浅色。
fn half_rows(modules: &[Vec<bool>], quiet: usize) -> Vec<Vec<(bool, bool)>> {
    let grid = padded(modules, quiet);
    grid.chunks(2)
        .map(|pair| {
            (0..pair[0].len())
                .map(|x| (pair[0][x], pair.get(1).is_some_and(|r| r[x])))
                .collect()
        })
        .collect()
}

/// 深色、浅色。没有颜色时也用 16 色黑白（见模块说明）。
fn colors(depth: Depth) -> (Color, Color) {
    match depth {
        Depth::True => (RGB_DARK, RGB_LIGHT),
        Depth::Ansi256 => (INDEXED_DARK, INDEXED_LIGHT),
        Depth::Ansi16 | Depth::Mono => (Color::Black, Color::White),
    }
}

/// 按主题取深色、浅色：Linux 纯文字控制台不管色深都用 [`CONSOLE_LIGHT`]，其余见 [`colors`]。
fn theme_colors(theme: &Theme) -> (Color, Color) {
    if theme.glyph_set == GlyphSet::Console {
        (CONSOLE_DARK, CONSOLE_LIGHT)
    } else {
        colors(theme.depth)
    }
}

/// 这一格是不是半块画法的二维码（▄，前景和底色都是写死的黑或白）。
/// 16 色和无色下也认 Linux 控制台的 [`CONSOLE_LIGHT`]。
pub fn is_code_cell(cell: &Cell, depth: Depth) -> bool {
    let (dark, light) = colors(depth);
    let console = matches!(depth, Depth::Ansi16 | Depth::Mono);
    let ours = |c: Color| c == dark || c == light || (console && c == CONSOLE_LIGHT);
    cell.symbol() == LOWER && ours(cell.fg) && ours(cell.bg)
}

pub struct QrCode<'a> {
    pub modules: &'a [Vec<bool>],
    pub theme: Theme,
    pub shape: Shape,
}

impl Widget for QrCode<'_> {
    fn render(self, area: Rect, buf: &mut Buffer) {
        let (dark, light) = theme_colors(&self.theme);
        if !self.shape.fits(self.modules.len(), area.width, area.height) {
            return;
        }
        match self.shape.paint {
            Paint::HalfBlock => {
                let pick = |is_dark: bool| if is_dark { dark } else { light };
                for (row, line) in half_rows(self.modules, self.shape.quiet).iter().enumerate() {
                    let y = area.y + row as u16;
                    for (col, (top, bottom)) in line.iter().enumerate() {
                        let style = Style::default().fg(pick(*bottom)).bg(pick(*top));
                        buf[(area.x + col as u16, y)]
                            .set_symbol(LOWER)
                            .set_style(style);
                    }
                }
            }
            Paint::Cells => {
                for (row, line) in padded(self.modules, self.shape.quiet).iter().enumerate() {
                    let y = area.y + row as u16;
                    for (col, is_dark) in line.iter().enumerate() {
                        let color = if *is_dark { dark } else { light };
                        let style = Style::default().fg(color).bg(color);
                        for half in 0..CELL_COLS {
                            let x = area.x + (col * CELL_COLS + half) as u16;
                            buf[(x, y)].set_symbol(EMPTY).set_style(style);
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "qr_tests.rs"]
mod tests;
