//! `ui::welcome` 的单测：整字标居中、细线与字标同宽、只放品牌、窄窗口退成一行。

use super::*;
use crate::theme::{Depth, GlyphSet, RenderProfile};

const TAGLINE: &str = "信息与你无限";

fn theme() -> Theme {
    Theme {
        depth: Depth::True,
        light: false,
        glyph_set: GlyphSet::Full,
        profile: RenderProfile::default(),
    }
}

fn line_w(line: &Line<'_>) -> usize {
    crate::ui::spans_width(&line.spans)
}

fn text(line: &Line<'_>) -> String {
    line.spans.iter().map(|s| s.content.as_ref()).collect()
}

fn banner(w: usize) -> Vec<Line<'static>> {
    let theme = theme();
    centered(
        &theme,
        &pixel::rows(&logo::still(false), &theme),
        TAGLINE,
        w,
    )
}

#[test]
fn wordmark_is_centered_with_a_rule_and_tagline() {
    for w in [MIN_W, 80, 120] {
        let out = banner(w);
        // 空行 + 字标 4 行 + 细线 + 标语。
        assert_eq!(out.len(), 1 + usize::from(logo::BIG_H) + 2, "w={w}");
        let pad = (w - usize::from(BIG_W)) / 2;
        for line in &out[1..=usize::from(logo::BIG_H)] {
            assert_eq!(line_w(line), pad + usize::from(BIG_W), "w={w}");
        }
        let rule = &out[1 + usize::from(logo::BIG_H)];
        assert_eq!(line_w(rule), pad + usize::from(BIG_W));
        let tagline = out.last().unwrap();
        assert!(text(tagline).ends_with(TAGLINE));
        assert_eq!(line_w(tagline), (w - width(TAGLINE)) / 2 + width(TAGLINE));
    }
}

#[test]
fn banner_carries_no_info_shown_elsewhere() {
    let all: String = banner(120).iter().map(text).collect();
    for dup in ["/help", "/mobile", "Ctrl+", "@", "0."] {
        assert!(!all.contains(dup), "{dup}");
    }
}

#[test]
fn long_tagline_is_cut_to_the_width() {
    let theme = theme();
    let long = "很长".repeat(80);
    let out = centered(&theme, &pixel::rows(&logo::still(false), &theme), &long, 70);
    assert!(out.iter().all(|l| line_w(l) <= 70));
}

#[test]
fn one_line_fits_the_width_and_keeps_the_brand_first() {
    let theme = theme();
    for w in [10, 30, MIN_W - 1] {
        let line = one_line(&theme, TAGLINE, w);
        assert!(line_w(&line) <= w);
        assert!(text(&line).contains("Stabl"), "w={w}");
    }
    assert!(text(&one_line(&theme, TAGLINE, 40)).ends_with(TAGLINE));
}

#[test]
fn brand_and_tagline_follow_the_build_flavor() {
    let line = text(&one_line(&theme(), TAGLINE, MIN_W - 1));
    assert!(line.contains(crate::flavor::PRODUCT_NAME), "{line}");
    let me = cfg!(feature = "me");
    assert_eq!(crate::flavor::PRODUCT_NAME.ends_with(" Me"), me);
    assert_eq!(crate::flavor::TAGLINE_KEY.ends_with("Me"), me);
}
