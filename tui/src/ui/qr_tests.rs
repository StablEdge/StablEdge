use super::*;
use crate::term::vt::UniPair;
use crate::theme::{GlyphSet, RenderProfile};

fn theme(depth: Depth, glyph_set: GlyphSet) -> Theme {
    Theme {
        depth,
        light: false,
        glyph_set,
        profile: RenderProfile::default(),
    }
}

fn wide_ambiguous(glyph_set: GlyphSet) -> Theme {
    Theme {
        profile: RenderProfile {
            legacy: true,
            wide_ambiguous: true,
            ..RenderProfile::default()
        },
        ..theme(Depth::Ansi256, glyph_set)
    }
}

const HALF: Shape = Shape {
    paint: Paint::HalfBlock,
    quiet: QUIET,
};
const CELLS: Shape = Shape {
    paint: Paint::Cells,
    quiet: QUIET,
};

/// 21×21（版本 1 的边长），左上角、右下角各一个深色模块。
fn version1() -> Vec<Vec<bool>> {
    let mut m = vec![vec![false; 21]; 21];
    m[0][0] = true;
    m[20][20] = true;
    m
}

#[test]
fn size_counts_quiet_zone_and_paint() {
    assert_eq!(HALF.size(21), (29, 15));
    assert_eq!(HALF.size(25), (33, 17));
    assert_eq!(CELLS.size(21), (58, 29));
    let narrow = Shape {
        quiet: QUIET_MIN,
        ..HALF
    };
    assert_eq!(narrow.size(21), (25, 13));
    let rows = half_rows(&version1(), QUIET);
    assert_eq!(rows.len(), 15);
    assert!(rows.iter().all(|r| r.len() == 29));
}

#[test]
fn quiet_zone_is_light() {
    let rows = half_rows(&version1(), QUIET);
    let light = (false, false);
    // 上下静区各 4 个模块 = 2 行字符，全是浅色。
    for r in rows.iter().take(QUIET / 2) {
        assert!(r.iter().all(|c| *c == light));
    }
    // 每行左右各 4 列浅色。
    for r in &rows {
        assert!(r[..QUIET].iter().all(|c| *c == light));
        assert!(r[r.len() - QUIET..].iter().all(|c| *c == light));
    }
    // 左上角模块在第 2 行字符的上半格。
    assert_eq!(rows[QUIET / 2][QUIET], (true, false));
}

#[test]
fn odd_height_last_row_bottom_is_light() {
    // 1×1 全黑：加静区后 9 行模块 → 5 行字符，模块在第 5 行模块（第 3 行字符上半）。
    let rows = half_rows(&[vec![true]], QUIET);
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[2][QUIET], (true, false));
    assert!(rows[4].iter().all(|c| *c == (false, false)));
}

#[test]
fn paint_avoids_glyphs_only_where_they_break() {
    let unknown = Probe::Unknown;
    assert_eq!(
        paint_for(&theme(Depth::True, GlyphSet::Full), false, unknown),
        Paint::HalfBlock
    );
    // 新式控制台的 basic 符号集照样画半块（以前这里整个不画码）；不看实测。
    assert_eq!(
        paint_for(&theme(Depth::True, GlyphSet::Basic), false, Probe::Wide),
        Paint::HalfBlock
    );
    // 老控制台配中文代码页：实测 ▄ 一列宽才画半块；两列或测不出改用色块。
    let cjk = wide_ambiguous(GlyphSet::Basic);
    assert_eq!(paint_for(&cjk, true, Probe::Narrow), Paint::HalfBlock);
    assert_eq!(paint_for(&cjk, true, Probe::Wide), Paint::Cells);
    assert_eq!(paint_for(&cjk, true, unknown), Paint::Cells);
    // ascii 符号集（如 Linux 本地 tty）：UTF-8 区域设置下照样能画半块，否则用色块。
    assert_eq!(
        paint_for(&theme(Depth::Ansi16, GlyphSet::Ascii), true, unknown),
        Paint::HalfBlock
    );
    assert_eq!(
        paint_for(&theme(Depth::Ansi16, GlyphSet::Ascii), false, unknown),
        Paint::Cells
    );
}

#[test]
fn probe_columns_map_to_narrow_wide_or_unknown() {
    assert_eq!(classify(1), Probe::Narrow);
    assert_eq!(classify(2), Probe::Wide);
    assert_eq!(classify(UNMEASURED), Probe::Unknown);
    assert_eq!(classify(PROBE_FAILED), Probe::Unknown);
}

#[test]
fn locale_check_follows_c_library_order() {
    let env = |pairs: &'static [(&'static str, &'static str)]| {
        move |key: &str| {
            pairs
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| (*v).to_owned())
        }
    };
    assert!(locale_is_utf8(env(&[("LANG", "zh_CN.UTF-8")])));
    assert!(locale_is_utf8(env(&[
        ("LC_CTYPE", "en_US.utf8"),
        ("LANG", "C")
    ])));
    assert!(!locale_is_utf8(env(&[
        ("LC_ALL", "C"),
        ("LANG", "en_US.UTF-8")
    ])));
    // 空值跳过，看下一个。
    assert!(locale_is_utf8(env(&[
        ("LC_ALL", ""),
        ("LANG", "en_US.UTF-8")
    ])));
    assert!(!locale_is_utf8(env(&[])));
}

#[test]
fn pick_falls_back_to_narrow_quiet_zone_then_none() {
    let full = theme(Depth::True, GlyphSet::Full);
    assert_eq!(pick(&full, 21, 29, 15), Some(HALF));
    let narrow = pick(&full, 21, 28, 15).expect("narrow quiet zone fits");
    assert_eq!(narrow.quiet, QUIET_MIN);
    assert_eq!(pick(&full, 21, 24, 13), None);
    // 没有颜色也画（16 色黑白）。
    assert!(pick(&theme(Depth::Mono, GlyphSet::Full), 21, 80, 40).is_some());
}

#[test]
fn half_block_paints_only_lower_halves_in_black_and_white() {
    // 2×1：上黑下白、上白下黑各一列，加静区 10 列 × 9 行模块 → 10 × 5 格。
    let area = Rect::new(0, 0, 10, 5);
    let mut buf = Buffer::empty(area);
    let modules = vec![vec![true, false], vec![false, true]];
    QrCode {
        modules: &modules,
        theme: theme(Depth::Ansi16, GlyphSet::Full),
        shape: HALF,
    }
    .render(area, &mut buf);
    // 字体只要有 ▄：每格都是它，上半看底色、下半看前景色。
    assert!(buf.content.iter().all(|c| c.symbol() == LOWER));
    let (top_dark, bottom_dark) = (&buf[(4, 2)], &buf[(5, 2)]);
    assert_eq!((top_dark.bg, top_dark.fg), (Color::Black, Color::White));
    assert_eq!(
        (bottom_dark.bg, bottom_dark.fg),
        (Color::White, Color::Black)
    );
    for y in 0..5u16 {
        for x in 0..10u16 {
            if (x, y) != (4, 2) && (x, y) != (5, 2) {
                assert_eq!(
                    (buf[(x, y)].bg, buf[(x, y)].fg),
                    (Color::White, Color::White)
                );
            }
        }
    }
    // 放不下就什么都不画。
    let small = Rect::new(0, 0, 8, 5);
    let mut buf = Buffer::empty(small);
    QrCode {
        modules: &modules,
        theme: theme(Depth::True, GlyphSet::Full),
        shape: HALF,
    }
    .render(small, &mut buf);
    assert_eq!(buf[(0, 0)].bg, Color::Reset);
}

#[test]
fn code_cells_are_recognised_for_the_ascii_fold() {
    let area = Rect::new(0, 0, 9, 5);
    let mut buf = Buffer::empty(area);
    let modules = vec![vec![true]];
    QrCode {
        modules: &modules,
        theme: theme(Depth::Ansi256, GlyphSet::Basic),
        shape: HALF,
    }
    .render(area, &mut buf);
    // 静区和码里的格都要跳过。
    assert!(buf.content.iter().all(|c| is_code_cell(c, Depth::Ansi256)));
    // 别处的 ▄（不是写死的黑白）和 █ 照样折。
    let mut other = Cell::default();
    other.set_symbol(LOWER);
    assert!(!is_code_cell(&other, Depth::Ansi256));
    other
        .set_symbol("█")
        .set_fg(INDEXED_DARK)
        .set_bg(INDEXED_LIGHT);
    assert!(!is_code_cell(&other, Depth::Ansi256));
}

/// Linux 纯文字控制台的字体覆盖（只列出的字符算有）。
fn font_of(chars: &str) -> FontCoverage {
    let pairs: Vec<UniPair> = chars
        .chars()
        .filter_map(|c| u16::try_from(u32::from(c)).ok())
        .map(|unicode| UniPair {
            unicode,
            _fontpos: 0,
        })
        .collect();
    FontCoverage::from_pairs(&pairs)
}

#[test]
fn console_paints_half_blocks_only_when_the_font_has_lower_half() {
    assert_eq!(console_paint(Some(&font_of("▄"))), Paint::HalfBlock);
    // 只要 ▄ 一个字形；▀ █ 有没有都不看。
    assert_eq!(console_paint(Some(&font_of("█▀"))), Paint::Cells);
    assert_eq!(console_paint(Some(&font_of(""))), Paint::Cells);
    // 读不到字体：色块不依赖任何字形。
    assert_eq!(console_paint(None), Paint::Cells);
}

#[test]
fn console_uses_standard_white_and_is_still_recognised() {
    let area = Rect::new(0, 0, 9, 5);
    let mut buf = Buffer::empty(area);
    let modules = vec![vec![true]];
    QrCode {
        modules: &modules,
        theme: theme(Depth::Ansi16, GlyphSet::Console),
        shape: HALF,
    }
    .render(area, &mut buf);
    assert!(buf
        .content
        .iter()
        .all(|c| c.fg != Color::White && c.bg != Color::White));
    assert_eq!(buf[(0, 0)].bg, CONSOLE_LIGHT);
    // 出帧后处理（读不到字体时的 ascii_fold）照样跳过这些格。
    assert!(buf.content.iter().all(|c| is_code_cell(c, Depth::Ansi16)));
    assert!(buf.content.iter().all(|c| is_code_cell(c, Depth::Mono)));
}

#[test]
fn cells_paint_two_spaces_per_module_with_background_only() {
    // 1×1 全黑，静区 4：9×9 模块 → 18 列 × 9 行。
    let area = Rect::new(0, 0, 18, 9);
    let mut buf = Buffer::empty(area);
    let modules = vec![vec![true]];
    QrCode {
        modules: &modules,
        theme: theme(Depth::Mono, GlyphSet::Ascii),
        shape: CELLS,
    }
    .render(area, &mut buf);
    for y in 0..9u16 {
        for x in 0..18u16 {
            let cell = &buf[(x, y)];
            assert_eq!(cell.symbol(), " ");
            let dark = y == 4 && (x == 8 || x == 9);
            let want = if dark { Color::Black } else { Color::White };
            assert_eq!(cell.bg, want, "({x}, {y})");
        }
    }
}
