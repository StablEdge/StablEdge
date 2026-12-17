//! 字形替代表（`theme::substitutes`）。

use std::collections::HashSet;

use unicode_width::UnicodeWidthChar;

use super::*;

const ASCII_ONLY: fn(char) -> bool = |_| false;

#[test]
fn every_entry_ends_in_ascii_and_stays_one_cell() {
    let mut seen = HashSet::new();
    for (from, candidates) in VT_GLYPH_SUBSTITUTES {
        assert!(seen.insert(*from), "重复的条目 {from}");
        assert!(!from.is_ascii(), "{from}");
        let last = candidates.chars().last().expect("至少一个候选");
        assert!(
            last.is_ascii() && !last.is_ascii_control(),
            "{from} → {last:?}"
        );
        for c in candidates.chars() {
            assert_ne!(c, *from);
            assert_eq!(c.width(), Some(1), "{from} → {c} 要一格");
        }
    }
}

#[test]
fn ascii_only_font_gets_ascii() {
    for (from, _) in VT_GLYPH_SUBSTITUTES {
        let to = substitute(*from, ASCII_ONLY).expect("表里有");
        assert!(to.is_ascii(), "{from} → {to}");
    }
    assert_eq!(substitute('╭', ASCII_ONLY), Some('+'));
    assert_eq!(substitute('━', ASCII_ONLY), Some('#'));
    // 表外的字符不归这张表管。
    assert_eq!(substitute('中', ASCII_ONLY), None);
    assert_eq!(substitute('a', ASCII_ONLY), None);
}

#[test]
fn covered_candidates_are_preferred_in_order() {
    let box_font = |c: char| matches!(c, '┌' | '═' | '•');
    assert_eq!(substitute('╭', box_font), Some('┌'));
    assert_eq!(substitute('━', box_font), Some('═'));
    assert_eq!(substitute('●', box_font), Some('•'));
    // 候选没有就退到 ASCII。
    assert_eq!(substitute('╯', box_font), Some('+'));
}

#[test]
fn spinner_frames_still_turn() {
    let frames: Vec<char> = ["⠋", "⠙", "⠹", "⠸"]
        .iter()
        .filter_map(|s| s.chars().next())
        .filter_map(|c| substitute(c, ASCII_ONLY))
        .collect();
    assert_eq!(frames, ['-', '\\', '|', '/']);
}

#[test]
fn gauge_full_and_empty_stay_distinct() {
    for font in [ASCII_ONLY, |c: char| c == '═' || c == '─'] {
        let full = substitute('━', font);
        let empty = if font('─') {
            Some('─')
        } else {
            substitute('─', font)
        };
        assert_ne!(full, empty);
    }
}
