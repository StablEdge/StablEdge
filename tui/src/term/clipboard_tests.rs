//! OSC 52 剪贴板（`term::clipboard`）。

use super::*;

#[test]
fn base64_matches_the_rfc_4648_vectors() {
    let cases = [
        ("", ""),
        ("f", "Zg=="),
        ("fo", "Zm8="),
        ("foo", "Zm9v"),
        ("foob", "Zm9vYg=="),
        ("fooba", "Zm9vYmE="),
        ("foobar", "Zm9vYmFy"),
    ];
    for (plain, coded) in cases {
        assert_eq!(encode(plain.as_bytes()), coded, "{plain}");
    }
    // 高位字节（非 ASCII 的 UTF-8）。
    assert_eq!(encode("配".as_bytes()), "6YWN");
    assert_eq!(encode(&[0xff, 0xfe]), "//4=");
}

#[test]
fn sequence_is_osc_52_with_string_terminator_and_no_raw_text() {
    let link = "stabledge-companion://pair?v=2&t=a\x1bb";
    let mut out = Vec::new();
    copy(&mut out, link).unwrap();
    let text = String::from_utf8(out).unwrap();
    assert!(text.starts_with("\x1b]52;c;"), "{text:?}");
    assert!(text.ends_with("\x1b\\"), "{text:?}");
    // 载荷里只有 base64 字符：原文的 ESC 不会提前结束序列。
    let body = &text["\x1b]52;c;".len()..text.len() - 2];
    assert!(
        body.bytes().all(|b| ALPHABET.contains(&b) || b == b'='),
        "{body}"
    );
    assert_eq!(body, encode(link.as_bytes()));
}
