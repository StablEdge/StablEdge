//! 防注入的 Markdown 小工具（前端 `markdownSafe.ts`、`definitionStrip.ts` 与 `renderBlocks.ts`
//! 里的附件标签替换）：动态长度的代码围栏、结构标签转义、截断、附件写法、definition 分段兜底剥离。

use std::sync::LazyLock;

use regex::{Captures, Regex};

use super::constants::{
    keys, DEFINITION_BODY_TAG, DEFINITION_FOOT_TAG, DEFINITION_HEAD_TAG, MIN_FENCE_LENGTH,
    STRUCTURAL_TAGS,
};
use super::Translate;

/// definition.py 转义正文里分段标签时只把开头的 `<` 换成它。
const DEFINITION_ESCAPED_LT: &str = "&lt;";

static STRUCTURAL_TAG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i)<(\s*/?\s*)({})(?-u:\b)",
        STRUCTURAL_TAGS.join("|")
    ))
    .expect("valid structural tag regex")
});
static FENCE_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}(`{3,}|~{3,})").expect("valid fence regex"));
static INLINE_SPECIAL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\\`*_\[\]<>#|!]").expect("valid inline regex"));
static NEWLINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\r?\n").expect("valid newline regex"));
static FILE_MARKER_GLOBAL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<file:[^>]+>").expect("valid file marker regex"));
static FILE_MARKER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^<file:([^|]+)\|([^|]+)\|([^>|]*)(?:\|([^>]+))?>$").expect("valid marker regex")
});
static BODY_RE: LazyLock<Regex> = LazyLock::new(|| block_re(DEFINITION_BODY_TAG));
static STRIPPED_BLOCK_RES: LazyLock<[Regex; 2]> =
    LazyLock::new(|| [block_re(DEFINITION_HEAD_TAG), block_re(DEFINITION_FOOT_TAG)]);
static ESCAPED_OPENER_RE: LazyLock<Regex> = LazyLock::new(|| {
    let family = DEFINITION_HEAD_TAG.split('-').next().unwrap_or_default();
    Regex::new(&format!(
        r"(?i){}(\s*/?\s*{}-)",
        regex::escape(DEFINITION_ESCAPED_LT),
        regex::escape(family)
    ))
    .expect("valid escaped opener regex")
});

fn block_re(tag: &str) -> Regex {
    Regex::new(&format!(r"(?m)^<{tag}>\n((?s:.)*?)\n</{tag}>$")).expect("valid definition regex")
}

/// JS `String.prototype.trim`：Unicode 空白之外还去掉 BOM。
pub(super) fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// 内容里最长的连续反引号 + 1，至少 `MIN_FENCE_LENGTH`。
pub(super) fn fence_for(content: &str) -> String {
    let mut longest = 0;
    let mut run = 0;
    for c in content.chars() {
        run = if c == '`' { run + 1 } else { 0 };
        longest = longest.max(run);
    }
    "`".repeat(MIN_FENCE_LENGTH.max(longest + 1))
}

/// 把内容放进代码围栏；围栏长度按内容动态计算，内容里的反引号无法提前闭合它。
pub(super) fn fenced(content: &str, lang: &str) -> String {
    let fence = fence_for(content);
    format!("{fence}{lang}\n{content}\n{fence}")
}

fn escape_structural_tags(line: &str) -> String {
    STRUCTURAL_TAG_RE
        .replace_all(line, "&lt;${1}${2}")
        .into_owned()
}

/// 用户 / 助手正文：Markdown 原样输出，只转义正文里的 `<details>` / `</summary>` 等结构标签；
/// 代码围栏里的内容不转义，末尾没闭合的围栏替它补上。
pub(super) fn safe_markdown_body(text: &str) -> String {
    let mut open: Option<String> = None;
    let mut out: Vec<String> = Vec::new();
    for line in text.split('\n') {
        let fence = FENCE_LINE_RE
            .captures(line)
            .and_then(|caps| caps.get(1))
            .map(|m| m.as_str());
        match (&open, fence) {
            (None, Some(fence)) => {
                open = Some(fence.to_owned());
                out.push(line.to_owned());
            }
            (None, None) => out.push(escape_structural_tags(line)),
            (Some(opened), fence) => {
                let closes = fence.is_some_and(|fence| {
                    fence.chars().next() == opened.chars().next()
                        && fence.len() >= opened.len()
                        && js_trim(line)
                            .get(fence.len()..)
                            .is_none_or(|rest| rest.is_empty())
                });
                if closes {
                    open = None;
                }
                out.push(line.to_owned());
            }
        }
    }
    if let Some(opened) = open {
        out.push(opened);
    }
    out.join("\n")
}

/// 行内文本（标题、文件名、工具名）：换行改空格，转义 Markdown 与 HTML 特殊字符。
pub(super) fn escape_inline(text: &str) -> String {
    let flat = NEWLINE_RE.replace_all(text, " ");
    INLINE_SPECIAL_RE
        .replace_all(&flat, |caps: &Captures| format!("\\{}", &caps[0]))
        .into_owned()
}

/// `<summary>` 里的文本：HTML 转义。
pub(super) fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// 按码点截断；返回截断后的文本与原长（未截断时为 `None`）。
pub(super) fn truncate_chars(text: &str, max: usize) -> (String, Option<usize>) {
    let count = text.chars().count();
    if count <= max {
        return (text.to_owned(), None);
    }
    (text.chars().take(max).collect(), Some(count))
}

pub(super) fn truncated_note(t: Translate<'_>, original_length: usize) -> String {
    let length = original_length.to_string();
    format!("*{}*", t(keys::TRUNCATED, &[("length", &length)]))
}

/// 附件的唯一写法入口：只写文件名，不泄露本机路径（同前端 `ATTACHMENT_LINK_MODE = "name"`）。
pub(super) fn format_attachment(name: &str, path: &str) -> String {
    let label = if !name.is_empty() {
        name
    } else {
        path.rsplit(['\\', '/'])
            .next()
            .filter(|last| !last.is_empty())
            .unwrap_or(path)
    };
    escape_inline(label)
}

/// 正文里的 `<file:…>` 标签就地换成附件写法。
pub(super) fn replace_file_markers(text: &str) -> String {
    FILE_MARKER_GLOBAL_RE
        .replace_all(text, |caps: &Captures| {
            let marker = &caps[0];
            match FILE_MARKER_RE.captures(marker) {
                Some(parsed) => format_attachment(&parsed[2], &parsed[3]),
                None => marker.to_owned(),
            }
        })
        .into_owned()
}

/// 还原 definition.py 对分段标签开头 `<` 的转义。
fn unescape_definition_tags(text: &str) -> String {
    ESCAPED_OPENER_RE.replace_all(text, "<${1}").into_owned()
}

/// 有 body 块时只取 body（并还原转义）；否则删掉整块的 head / foot，其余原样返回。
pub(super) fn strip_definition_blocks(text: &str) -> String {
    if let Some(body) = BODY_RE.captures(text) {
        return unescape_definition_tags(&body[1]);
    }
    let mut out = text.to_owned();
    for re in STRIPPED_BLOCK_RES.iter() {
        out = re.replace_all(&out, "").into_owned();
    }
    if out == text {
        out
    } else {
        js_trim(&out).to_owned()
    }
}
