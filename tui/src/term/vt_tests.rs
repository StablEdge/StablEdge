//! 内核字体映射表解析与覆盖判定（`term::vt`）。

use super::*;

fn pair(unicode: u16, fontpos: u16) -> UniPair {
    UniPair {
        unicode,
        _fontpos: fontpos,
    }
}

/// 内核结构体布局：两个 u16，共 4 字节。
#[test]
fn unipair_matches_kernel_layout() {
    assert_eq!(std::mem::size_of::<UniPair>(), 4);
    assert_eq!(std::mem::align_of::<UniPair>(), 2);
}

#[test]
fn parses_unimap_entries() {
    // ▀ ▄ █ 映到同一套字形以外的位置；同一字符映两次只算一次；代理区码位跳过。
    let pairs = [
        pair(0x2580, 223),
        pair(0x2584, 220),
        pair(0x2588, 219),
        pair(0x2588, 219),
        pair(0x0416, 150),
        pair(0xD800, 1),
    ];
    let font = FontCoverage::from_pairs(&pairs);
    for c in ['▀', '▄', '█', 'Ж'] {
        assert!(font.covers(c), "{c}");
    }
    assert!(!font.covers('中'));
    assert!(!font.covers('✦'));
}

#[test]
fn ascii_is_always_covered() {
    let ascii = FontCoverage::ascii_only();
    for c in [' ', 'a', 'Z', '0', '#', '~'] {
        assert!(ascii.covers(c), "{c:?}");
    }
    // 控制字符、非 ASCII 都不算。
    assert!(!ascii.covers('\u{7}') && !ascii.covers('é') && !ascii.covers('─'));
    // 映射表里没有 ASCII 也照样算能画。
    let only_box = FontCoverage::from_pairs(&[pair(0x2500, 196)]);
    assert!(only_box.covers('a') && only_box.covers('─'));
}

#[test]
fn probe_results_become_coverage() {
    // 不是 VT。
    assert_eq!(coverage_of(None), None);
    // 是 VT、映射表没读到：只有 ASCII。
    assert_eq!(coverage_of(Some(None)), Some(FontCoverage::ascii_only()));
    // 是 VT、读到了。
    let read = coverage_of(Some(Some(vec![pair(0x0436, 166)]))).expect("VT");
    assert!(read.covers('ж') && !read.covers('Ж'));
}
