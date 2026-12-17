//! Linux 纯文字控制台（`term::vt`）下的渲染档：内核 VT 只有 16 色，符号表走 console 档
//! （full 字符，出帧前按字体逐格替换）。不是 VT 时什么都不改。

use ratatui::style::Color;

use super::{Depth, GlyphSet, Theme};

/// 内核 VT 黑底上发暗、看不清的蓝（4 号、12 号）。
const VT_DARK_BLUES: [Color; 2] = [Color::Blue, Color::LightBlue];
/// 换成的亮色：和工具调用用的青（6 号）同色系但更亮，仍然分得开。
const VT_BRIGHT: Color = Color::LightCyan;

impl Theme {
    /// `vt` 为真（确认是内核 VT）时：色深最多 16 色，不发 256 色和真彩色转义（无色照旧）；
    /// 没用 `STABLEDGE_TUI_GLYPHS` 指定符号集（`glyphs_forced` 为假）时改用 console 档。
    /// console 档不画像素 logo（[`Theme::pixels`] 为假），logo 和欢迎横幅走单行文字。
    pub fn with_vt(mut self, vt: bool, glyphs_forced: bool) -> Self {
        if !vt {
            return self;
        }
        if matches!(self.depth, Depth::True | Depth::Ansi256) {
            self.depth = Depth::Ansi16;
        }
        if !glyphs_forced {
            self.glyph_set = GlyphSet::Console;
        }
        self
    }

    /// 深色底的 console 档：把发暗的蓝换成亮青（强调色、链接、logo 都用蓝）。认 console 档
    /// 和 [`crate::ui::qr`] 一样；用 `STABLEDGE_TUI_GLYPHS` 指定了符号集的照原色。
    pub(super) fn vt_bright(&self, color: Option<Color>) -> Option<Color> {
        match color {
            Some(c) if self.glyph_set == GlyphSet::Console && VT_DARK_BLUES.contains(&c) => {
                Some(VT_BRIGHT)
            }
            other => other,
        }
    }

    /// 能不能写 OSC 8（链接）、OSC 52（剪贴板）。老式控制台会把序列当字画出来；内核 VT 不认的
    /// OSC 会把后面的参数原样打在屏幕上（console 档就是 VT 的标记，指定了符号集的由调用方再看
    /// `term::vt::font`）。
    pub fn osc_ok(&self) -> bool {
        !self.profile.legacy && self.glyph_set != GlyphSet::Console
    }
}

#[cfg(test)]
#[path = "vt_tests.rs"]
mod tests;
