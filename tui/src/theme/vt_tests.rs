//! Linux 纯文字控制台渲染档（`Theme::with_vt`）。

use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

fn theme(depth: Depth, glyph_set: GlyphSet) -> Theme {
    Theme {
        depth,
        light: false,
        glyph_set,
        profile: RenderProfile::default(),
    }
}

#[test]
fn not_a_vt_changes_nothing() {
    let wt = theme(Depth::True, GlyphSet::Full);
    assert_eq!(wt.with_vt(false, false), wt);
    let conhost = theme(Depth::Ansi256, GlyphSet::Basic);
    assert_eq!(conhost.with_vt(false, true), conhost);
}

#[test]
fn vt_caps_colors_at_sixteen() {
    for depth in [Depth::True, Depth::Ansi256, Depth::Ansi16] {
        let vt = theme(depth, GlyphSet::Ascii).with_vt(true, false);
        assert_eq!(vt.depth, Depth::Ansi16, "{depth:?}");
    }
    // NO_COLOR 照旧不出颜色。
    let mono = theme(Depth::Mono, GlyphSet::Ascii).with_vt(true, false);
    assert_eq!(mono.depth, Depth::Mono);
    // 16 色下颜色都是 ANSI 基本色，没有真彩色、256 色。
    let vt = theme(Depth::True, GlyphSet::Full).with_vt(true, false);
    let color = vt.color(crate::theme::Tone::Accent);
    assert!(!matches!(
        color,
        Some(ratatui::style::Color::Rgb(..) | ratatui::style::Color::Indexed(_))
    ));
}

#[test]
fn vt_uses_console_glyphs_without_pixel_logo() {
    let vt = theme(Depth::True, GlyphSet::Ascii).with_vt(true, false);
    assert_eq!(vt.glyph_set, GlyphSet::Console);
    // 字符表同 full（出帧前再按字体换），框线直角，不画像素 logo、不播 logo 动画。
    assert_eq!(vt.glyphs().assistant, GlyphSet::Full.glyphs().assistant);
    assert_eq!(
        vt.glyph_set.border(),
        (ratatui::widgets::BorderType::Plain, None)
    );
    assert!(!vt.pixels() && !vt.animates());
}

#[test]
fn dark_blues_turn_bright_on_the_console_only() {
    use crate::theme::Tone;
    use ratatui::style::Color;
    let vt = theme(Depth::True, GlyphSet::Ascii).with_vt(true, false);
    assert_eq!(vt.color(Tone::Accent), Some(Color::LightCyan));
    // 不是蓝的不动。
    let plain16 = theme(Depth::Ansi16, GlyphSet::Ascii);
    assert_eq!(vt.color(Tone::Danger), plain16.color(Tone::Danger));
    // 普通 16 色终端、浅色底、自己指定了符号集：照原色。
    assert_eq!(plain16.color(Tone::Accent), Some(Color::LightBlue));
    let light = Theme { light: true, ..vt };
    assert_eq!(light.color(Tone::Accent), Some(Color::Blue));
    let forced = theme(Depth::True, GlyphSet::Basic).with_vt(true, true);
    assert_eq!(forced.color(Tone::Accent), Some(Color::LightBlue));
}

#[test]
fn osc_sequences_only_off_the_console_and_legacy_conhost() {
    assert!(theme(Depth::True, GlyphSet::Full).osc_ok());
    let vt = theme(Depth::True, GlyphSet::Full).with_vt(true, false);
    assert!(!vt.osc_ok());
    let legacy = Theme {
        profile: RenderProfile {
            legacy: true,
            ..RenderProfile::default()
        },
        ..theme(Depth::Ansi16, GlyphSet::Basic)
    };
    assert!(!legacy.osc_ok());
}

#[test]
fn forced_glyph_set_is_kept() {
    let forced = theme(Depth::True, GlyphSet::Basic).with_vt(true, true);
    assert_eq!(forced.glyph_set, GlyphSet::Basic);
    assert_eq!(forced.depth, Depth::Ansi16);
}
