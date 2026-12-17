use super::super::constants::{DOC_PAGE_BYTES, DOC_PAGE_UNITS, ELLIPSIS, SNIPPET_CHARS};
use super::super::text::{clip, collapse_ws, doc_page, js_trim, plain_snippet, strip_tags};

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn escaped_bytes(text: &str) -> usize {
    serde_json::to_string(text).unwrap().len()
}

#[test]
fn doc_page_keeps_cjk_under_the_frame_budget() {
    let text = "中".repeat(40_000);
    let all = units(&text);
    let (page, next) = doc_page(&all, 0);
    assert!(escaped_bytes(&page) <= DOC_PAGE_BYTES);
    assert_eq!(next, Some(page.encode_utf16().count()));
    let (rest, after) = doc_page(&all, next.unwrap());
    assert!(!rest.is_empty());
    assert!(after.is_some());
}

#[test]
fn doc_page_returns_short_text_whole() {
    let text = "# 标题\n正文";
    let (page, next) = doc_page(&units(text), 0);
    assert_eq!(page, text);
    assert_eq!(next, None);
}

#[test]
fn doc_page_at_the_end_is_empty() {
    let all = units("abc");
    assert_eq!(doc_page(&all, 3), (String::new(), None));
}

#[test]
fn doc_page_does_not_split_a_surrogate_pair() {
    // 第一页的边界正好落在表情的低代理上：退一个码元，表情整体进下一页。
    let text = format!("{}😀tail", "a".repeat(DOC_PAGE_UNITS - 1));
    let all = units(&text);
    let (page, next) = doc_page(&all, 0);
    assert_eq!(page, "a".repeat(DOC_PAGE_UNITS - 1));
    assert_eq!(next, Some(DOC_PAGE_UNITS - 1));
    let (second, end) = doc_page(&all, DOC_PAGE_UNITS - 1);
    assert_eq!(second, "😀tail");
    assert_eq!(end, None);
}

#[test]
fn doc_page_shrinks_when_escapes_inflate() {
    // 控制字符转义成 \u0001（6 字节）：起始一页超限，按 4/5 缩到预算内。
    let text = "\u{1}".repeat(DOC_PAGE_UNITS * 2);
    let (page, next) = doc_page(&units(&text), 0);
    assert!(escaped_bytes(&page) <= DOC_PAGE_BYTES);
    assert!(page.len() < DOC_PAGE_UNITS);
    assert_eq!(next, Some(page.len()));
}

#[test]
fn clip_counts_utf16_units() {
    let exact = "a".repeat(SNIPPET_CHARS);
    assert_eq!(clip(&exact, SNIPPET_CHARS), exact);
    let short = "a".repeat(SNIPPET_CHARS - 1);
    assert_eq!(clip(&short, SNIPPET_CHARS), short);
    let long = "a".repeat(SNIPPET_CHARS + 1);
    assert_eq!(
        clip(&long, SNIPPET_CHARS),
        format!("{}{ELLIPSIS}", "a".repeat(SNIPPET_CHARS))
    );
    assert_eq!(clip("  x  ", SNIPPET_CHARS), "x");
}

#[test]
fn clip_backs_off_instead_of_splitting_a_surrogate_pair() {
    // 前端在 200 码元处硬切，会留下孤立的高代理；这里退到 199 码元（已知差异）。
    let text = format!("{}😀b", "a".repeat(SNIPPET_CHARS - 1));
    assert_eq!(
        clip(&text, SNIPPET_CHARS),
        format!("{}{ELLIPSIS}", "a".repeat(SNIPPET_CHARS - 1))
    );
    let fits = format!("{}😀b", "a".repeat(SNIPPET_CHARS - 2));
    assert_eq!(
        clip(&fits, SNIPPET_CHARS),
        format!("{}😀{ELLIPSIS}", "a".repeat(SNIPPET_CHARS - 2))
    );
}

#[test]
fn plain_snippet_strips_tags_and_entities() {
    assert_eq!(plain_snippet("a&lt;b&gt;"), "a<b>");
    assert_eq!(plain_snippet("<mark>装</mark> &amp; 用"), "装 & 用");
    assert_eq!(plain_snippet("&quot;x&#39;"), "\"x'");
    // `&amp;lt;` 只解一层：最后才换 `&amp;`。
    assert_eq!(plain_snippet("&amp;lt;"), "&lt;");
}

#[test]
fn plain_snippet_uses_the_js_whitespace_set() {
    assert_eq!(plain_snippet("\u{3000}甲\u{FEFF}\u{A0}乙\n"), "甲 乙");
    // U+0085 不在 JS 的 `\s` 里：原样保留。
    assert_eq!(collapse_ws("a\u{85}b"), "a\u{85}b");
    assert_eq!(js_trim("\u{FEFF} x \u{3000}"), "x");
}

#[test]
fn strip_tags_keeps_unclosed_brackets() {
    assert_eq!(strip_tags("a<b>c"), "ac");
    assert_eq!(strip_tags("a<b<c>d"), "ad");
    assert_eq!(strip_tags("1 < 2"), "1 < 2");
    assert_eq!(strip_tags("<i>x</i> < y"), "x < y");
}
