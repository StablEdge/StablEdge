//! 文件名 / 纯文本行匹配器：用于 rg `--files` 输出的按名过滤，以及 SFTP
//! 兜底遍历（无远端 rg 时）的文件名 / 文件内容匹配。ripgrep 本身不做这两件
//! 事，因此这里是唯一实现，供 [`super::engine_local`] 与 [`super::engine_remote`]
//! 共用。

use super::codes;
use crate::commands::error::SerializableError;
use regex::Regex;

#[derive(Debug)]
pub struct TextMatcher {
    regex: Regex,
}

impl TextMatcher {
    pub fn build(
        query: &str,
        case_sensitive: bool,
        whole_word: bool,
        is_regex: bool,
    ) -> Result<Self, SerializableError> {
        let base = if is_regex {
            query.to_string()
        } else {
            regex::escape(query)
        };
        let bounded = if whole_word {
            format!(r"\b(?:{base})\b")
        } else {
            base
        };
        let pattern = if case_sensitive {
            bounded
        } else {
            format!("(?i){bounded}")
        };
        let regex = Regex::new(&pattern).map_err(|e| {
            SerializableError::new(
                codes::WORKSPACE_SEARCH_INVALID_REQUEST,
                format!("invalid regex: {e}"),
            )
        })?;
        Ok(Self { regex })
    }

    pub fn is_match(&self, text: &str) -> bool {
        self.regex.is_match(text)
    }

    /// 返回全部命中的 `(byte_start, byte_end)`，供内容检索按字符列换算。
    pub fn find_all<'a>(&'a self, text: &'a str) -> impl Iterator<Item = (usize, usize)> + 'a {
        self.regex.find_iter(text).map(|m| (m.start(), m.end()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn literal_query_is_escaped_when_not_regex() {
        let m = TextMatcher::build("a.b", false, false, false).unwrap();
        assert!(m.is_match("xa.by"));
        assert!(!m.is_match("xaZby"), "literal dot must not act as wildcard");
    }

    #[test]
    fn whole_word_requires_boundaries() {
        let m = TextMatcher::build("cat", true, true, false).unwrap();
        assert!(m.is_match("a cat sat"));
        assert!(!m.is_match("concatenate"));
    }

    #[test]
    fn case_insensitive_by_default_when_flag_false() {
        let m = TextMatcher::build("Hello", false, false, false).unwrap();
        assert!(m.is_match("say hello world"));
    }

    #[test]
    fn regex_mode_uses_raw_pattern() {
        let m = TextMatcher::build(r"f\w+o", false, false, true).unwrap();
        assert!(m.is_match("foo"));
    }

    #[test]
    fn invalid_regex_reports_structured_error() {
        let err = TextMatcher::build("(unterminated", false, false, true).unwrap_err();
        assert_eq!(err.code, codes::WORKSPACE_SEARCH_INVALID_REQUEST);
    }

    #[test]
    fn find_all_returns_byte_ranges_for_every_hit() {
        let m = TextMatcher::build("a", true, false, false).unwrap();
        let hits: Vec<_> = m.find_all("banana").collect();
        assert_eq!(hits, vec![(1, 2), (3, 4), (5, 6)]);
    }
}
