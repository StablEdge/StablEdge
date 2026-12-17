//! 语言降级提示（`ui::vt_notice`）。

use super::*;
use crate::text::width;
use crate::theme::{Depth, GlyphSet, RenderProfile};

const THEME: Theme = Theme {
    depth: Depth::Ansi16,
    light: false,
    glyph_set: GlyphSet::Console,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: false,
        wide_ambiguous: false,
    },
};

fn plain(lines: &[Line<'_>]) -> String {
    lines
        .iter()
        .map(|l| l.to_string())
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn notice_is_english_ascii_and_names_the_locale() {
    let text = plain(&notice_lines(&THEME, "zh-CN", 200));
    assert!(text.is_ascii(), "{text}");
    assert!(!text.contains(LOCALE_SLOT), "{text}");
    assert!(!text.contains("  "), "续行空白要被吃掉：{text}");
    for part in ["zh-CN", "SSH", "fbterm"] {
        assert!(text.contains(part), "{part}: {text}");
    }
}

#[test]
fn wide_text_notice_is_plain_ascii() {
    assert!(WIDE_TEXT_NOTICE.is_ascii());
    assert!(!WIDE_TEXT_NOTICE.contains("  "), "续行空白要被吃掉");
    for part in ["?", "SSH", "fbterm"] {
        assert!(WIDE_TEXT_NOTICE.contains(part), "{part}");
    }
}

#[test]
fn notice_wraps_within_width_and_row_limit() {
    for cols in [40u16, 60, 80, 132] {
        let lines = notice_lines(&THEME, "th-TH", cols);
        assert!(!lines.is_empty() && lines.len() <= MAX_ROWS, "{cols}");
        for line in &lines {
            assert!(width(&line.to_string()) <= usize::from(cols), "{cols}");
        }
    }
}

#[test]
fn no_fallback_draws_nothing() {
    // 单测里没有降级。
    assert!(lines(&THEME, 80).is_empty());
}
