//! 覆盖层用的主题色，数值取自 `src/index.css` 的 `:root`（亮）与 `.dark`（暗），`var()` 追到底。
//! 静态测试解析 index.css 逐个比对，主题改色而这里没跟上时测试会红。

use super::painter::Color;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Palette {
    /// `--overlay-scrim`：选区外的压暗。
    pub(crate) scrim: Color,
    /// `--scrim-soft`：尺寸标签、提示的底。
    pub(crate) scrim_soft: Color,
    /// `--on-scrim`：压暗上的字与手柄底色。
    pub(crate) on_scrim: Color,
    /// `--wna-primary`：选区描边、手柄边。
    pub(crate) brand: Color,
    /// `--wna-primary-bg`：工具按下态底（W②）。
    pub(crate) brand_soft: Color,
    /// `--surface-overlay`：工具条底（W②）。
    pub(crate) surface_overlay: Color,
    /// `--surface-hover`：工具悬停底（W②）。
    pub(crate) surface_hover: Color,
    /// `--border-default`：工具条边、分隔线（W②）。
    pub(crate) line: Color,
    /// `--fg-muted`：工具图标（W②）。
    pub(crate) fg_muted: Color,
    /// `--danger`：取消按钮（W②）。
    pub(crate) danger: Color,
    /// `--success`：完成按钮（W②）。
    pub(crate) success: Color,
}

pub(crate) const LIGHT: Palette = Palette {
    scrim: Color::rgba(0, 0, 0, 0.55),
    scrim_soft: Color::rgba(0, 0, 0, 0.6),
    on_scrim: Color::rgb(0xff, 0xff, 0xff),
    brand: Color::rgb(0x16, 0x77, 0xff),
    brand_soft: Color::rgb(0xe6, 0xf4, 0xff),
    surface_overlay: Color::rgb(0xff, 0xff, 0xff),
    surface_hover: Color::rgb(0xf3, 0xf4, 0xf6),
    line: Color::rgb(0xe6, 0xe7, 0xea),
    fg_muted: Color::rgb(0x5f, 0x5f, 0x69),
    danger: Color::rgb(0xdc, 0x26, 0x26),
    success: Color::rgb(0x16, 0xa3, 0x4a),
};

pub(crate) const DARK: Palette = Palette {
    scrim: Color::rgba(0, 0, 0, 0.55),
    scrim_soft: Color::rgba(0, 0, 0, 0.6),
    on_scrim: Color::rgb(0xff, 0xff, 0xff),
    brand: Color::rgb(0x3c, 0x89, 0xff),
    brand_soft: Color::rgba(60, 137, 255, 0.15),
    surface_overlay: Color::rgb(0x27, 0x27, 0x2a),
    surface_hover: Color::rgb(0x3f, 0x3f, 0x46),
    line: Color::rgba(63, 63, 70, 0.5),
    fg_muted: Color::rgb(0x9a, 0x9a, 0xa4),
    danger: Color::rgb(0xf8, 0x71, 0x71),
    success: Color::rgb(0x4a, 0xde, 0x80),
};

pub(crate) fn for_theme(dark: bool) -> &'static Palette {
    if dark {
        &DARK
    } else {
        &LIGHT
    }
}

#[cfg(test)]
#[path = "palette_tests.rs"]
mod tests;
