//! 纯文字控制台的换字体提示（`ui::vt_font_hint`）。

use std::path::PathBuf;

use super::*;
use crate::term::vt::UniPair;
use crate::theme::{Depth, RenderProfile};

const ROOM: Room = Room {
    need: (138, 69),
    now: (128, 48),
    half_fits: true,
};

fn font(chars: &[char]) -> FontCoverage {
    let pairs: Vec<UniPair> = chars
        .iter()
        .map(|c| UniPair {
            unicode: u16::try_from(u32::from(*c)).unwrap(),
            _fontpos: 0,
        })
        .collect();
    FontCoverage::from_pairs(&pairs)
}

/// 每组都「装了」第一个候选。
fn first(group: Group) -> Option<&'static str> {
    group.fonts().first().copied()
}

#[test]
fn missing_half_block_names_a_same_size_font_and_both_sizes() {
    let text = hint(&font(&['█']), ROOM, first).unwrap();
    assert!(text.is_ascii(), "{text}");
    let want = format!("setfont {}", SAME_SIZE_FONTS[0]);
    assert!(text.contains(&want), "{text}");
    for part in ["138 x 69", "128 x 48", "/mobile"] {
        assert!(text.contains(part), "{part}: {text}");
    }
    for slot in [NEED_SLOT, NOW_SLOT, FONT_SLOT] {
        assert!(!text.contains(slot), "{text}");
    }
    assert!(!text.contains("  "), "续行空白要被吃掉：{text}");
}

#[test]
fn small_fonts_when_half_blocks_would_still_not_fit_or_already_drawn() {
    let tiny = Room {
        half_fits: false,
        ..ROOM
    };
    let text = hint(&font(&[]), tiny, first).unwrap();
    let want = format!("setfont {}", SMALL_FONTS[0]);
    assert!(text.contains(&want), "{text}");
    let has_half = hint(&font(&[HALF_BLOCK]), ROOM, first).unwrap();
    assert!(has_half.contains(&want));
    assert!(has_half.contains("smaller"), "{has_half}");
}

#[test]
fn no_installed_candidate_gives_a_generic_hint() {
    let text = hint(&font(&[]), ROOM, |_| None).unwrap();
    assert!(text.is_ascii() && text.contains("setfont") && text.contains("138 x 69"));
    assert!(!text.contains(FONT_SLOT));
}

#[test]
fn first_existing_checks_every_dir_and_suffix_in_order() {
    let present = PathBuf::from(FONT_DIRS[1]).join(format!("{}.psfu.gz", SAME_SIZE_FONTS[2]));
    let found = first_existing(Group::SameSize.fonts(), |p| p == present.as_path());
    assert_eq!(found, Some(SAME_SIZE_FONTS[2]));
    assert_eq!(first_existing(Group::Small.fonts(), |_| false), None);
}

#[test]
fn not_the_console_glyph_set_means_no_hint() {
    let theme = Theme {
        depth: Depth::Ansi16,
        light: false,
        glyph_set: GlyphSet::Full,
        profile: RenderProfile::default(),
    };
    assert_eq!(console_hint(&theme, ROOM), None);
}
