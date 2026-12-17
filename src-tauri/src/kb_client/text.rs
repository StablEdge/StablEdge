//! 文本工具：按 UTF-16 码元计数的分页、裁剪与搜索摘要（与前端 JS 字符串语义对齐）。

use super::constants::{
    DOC_PAGE_BYTES, DOC_PAGE_SHRINK_DEN, DOC_PAGE_SHRINK_NUM, DOC_PAGE_UNITS, ELLIPSIS,
    SNIPPET_CHARS,
};
use std::ops::RangeInclusive;

const TAG_OPEN: char = '<';
const TAG_CLOSE: char = '>';
const SPACE: &str = " ";
/// 实体按顺序替换，`&amp;` 必须最后（前端 `plainSnippet`）。
const ENTITIES: [(&str, &str); 5] = [
    ("&lt;", "<"),
    ("&gt;", ">"),
    ("&quot;", "\""),
    ("&#39;", "'"),
    ("&amp;", "&"),
];
const LOW_SURROGATES: RangeInclusive<u16> = 0xDC00..=0xDFFF;
/// JS 正则 `\s` 的字符集：下面这些单个字符，加上 U+2000～U+200A。
const JS_SPACE_CHARS: [char; 14] = [
    '\t', '\n', '\u{B}', '\u{C}', '\r', ' ', '\u{A0}', '\u{1680}', '\u{2028}', '\u{2029}',
    '\u{202F}', '\u{205F}', '\u{3000}', '\u{FEFF}',
];
const JS_SPACE_RANGE: RangeInclusive<char> = '\u{2000}'..='\u{200A}';

/// JS 正则 `\s` 的字符集。与 `char::is_whitespace` 不同：不含 U+0085，含 U+FEFF。
pub(crate) fn is_js_space(c: char) -> bool {
    JS_SPACE_CHARS.contains(&c) || JS_SPACE_RANGE.contains(&c)
}

/// JS `String.prototype.trim`。
pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// JS `replace(/\s+/g, " ")`。
pub(crate) fn collapse_ws(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_space = false;
    for c in text.chars() {
        if is_js_space(c) {
            if !in_space {
                out.push_str(SPACE);
            }
            in_space = true;
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

pub(crate) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// trim 后超过 `limit` 个 UTF-16 码元就截断并加「…」。
///
/// 与前端 `clip` 的差异：前端按码元硬切，可能留下孤立的高代理；Rust 的 `String`
/// 表示不了孤立代理，所以边界落在代理对中间时退到前一个完整字符（少一个码元）。
pub(crate) fn clip(text: &str, limit: usize) -> String {
    let trimmed = js_trim(text);
    if utf16_len(trimmed) <= limit {
        return trimmed.to_string();
    }
    let mut units = 0;
    let mut end = 0;
    for (at, c) in trimmed.char_indices() {
        if units + c.len_utf16() > limit {
            break;
        }
        units += c.len_utf16();
        end = at + c.len_utf8();
    }
    format!("{}{ELLIPSIS}", &trimmed[..end])
}

/// 语义同 `/<[^>]*>/g`：从 `<` 到下一个 `>` 整段去掉；没有闭合的 `<` 原样保留。
pub(crate) fn strip_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(open) = rest.find(TAG_OPEN) {
        let Some(close) = rest[open..].find(TAG_CLOSE) else {
            break;
        };
        out.push_str(&rest[..open]);
        rest = &rest[open + close + TAG_CLOSE.len_utf8()..];
    }
    out.push_str(rest);
    out
}

/// 后端的 highlight 是转义过的 HTML 片段（含 `<mark>`），手机只要纯文本。
pub(crate) fn plain_snippet(html: &str) -> String {
    let mut text = strip_tags(html);
    for (entity, plain) in ENTITIES {
        text = text.replace(entity, plain);
    }
    clip(js_trim(&collapse_ws(&text)), SNIPPET_CHARS)
}

fn escaped_len(text: &str) -> usize {
    serde_json::to_string(text).map_or(usize::MAX, |json| json.len())
}

/// 从 `offset`（UTF-16 码元）起切一页正文：JSON 转义后不超过 [`DOC_PAGE_BYTES`]，不切开代理对。
/// 返回本页文本与下一页起点（到末尾时为 `None`）。算法逐行照抄前端 `docPage`。
pub(crate) fn doc_page(units: &[u16], offset: usize) -> (String, Option<usize>) {
    let len = units.len();
    let mut end = len.min(offset + DOC_PAGE_UNITS);
    loop {
        if end < len && LOW_SURROGATES.contains(&units[end]) {
            end -= 1;
        }
        // 正文来自 Rust `String`，切片只有在手机给的 offset 落在代理对中间时才不完整，此时按替换字符计。
        let text = String::from_utf16_lossy(&units[offset..end]);
        if end <= offset + 1 || escaped_len(&text) <= DOC_PAGE_BYTES {
            return (text, (end < len).then_some(end));
        }
        end = offset + (end - offset) * DOC_PAGE_SHRINK_NUM / DOC_PAGE_SHRINK_DEN;
    }
}
