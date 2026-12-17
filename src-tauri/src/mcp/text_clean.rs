//! 服务器自报文本进模型前的清理：去控制字符与零宽 / 方向控制字符，按字符截断。

/// 零宽与双向控制字符：可用于隐藏提示注入或伪装文本方向。
const INVISIBLE_CHARS: &[char] = &[
    '\u{200B}', '\u{200C}', '\u{200D}', '\u{200E}', '\u{200F}', '\u{2060}', '\u{FEFF}', '\u{202A}',
    '\u{202B}', '\u{202C}', '\u{202D}', '\u{202E}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
];
const ELLIPSIS: char = '…';

/// 去掉控制字符（保留换行与制表符）和零宽字符。
pub fn clean_text(raw: &str) -> String {
    raw.chars()
        .filter(|c| (!c.is_control() || *c == '\n' || *c == '\t') && !INVISIBLE_CHARS.contains(c))
        .collect::<String>()
        .trim()
        .to_owned()
}

/// 单行化（摘要 / 索引用）：换行与制表符换成空格。
pub fn single_line(raw: &str) -> String {
    clean_text(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// 按字符数截断，截断时末尾加省略号（省略号计入上限）。
pub fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push(ELLIPSIS);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_invisible_and_control() {
        assert_eq!(clean_text("a\u{200B}b\u{0007}c\u{202E}d\n"), "abcd");
        assert_eq!(clean_text("x\ny"), "x\ny");
        assert_eq!(single_line(" a \n b\t c "), "a b c");
    }

    #[test]
    fn truncation_counts_chars() {
        assert_eq!(truncate_chars("abc", 3), "abc");
        assert_eq!(truncate_chars("中文字符串", 3), "中文…");
        assert_eq!(truncate_chars("abcd", 3).chars().count(), 3);
    }
}
