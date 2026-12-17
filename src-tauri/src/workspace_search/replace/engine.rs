//! 受限正则替换引擎：命中数上限保护，纯 Host 端执行——前端只传
//! query/replacement/flags，不能下发任意命令（需求 §10）。

use crate::commands::error::SerializableError;
use crate::workspace_search::codes;
use crate::workspace_search::constants::REPLACE_MAX_HITS_PER_FILE;
use regex::{NoExpand, Regex};

#[derive(Debug)]
pub struct ReplaceEngine {
    regex: Regex,
    replacement: String,
    /// `false`（非正则模式）时替换文本按字面量写回，不展开 `$1` 之类的
    /// 分组引用——避免用户输入的普通替换文本里偶然出现的 `$` 被误解释。
    expand_groups: bool,
}

impl ReplaceEngine {
    pub fn build(
        query: &str,
        replacement: &str,
        case_sensitive: bool,
        whole_word: bool,
        is_regex: bool,
    ) -> Result<Self, SerializableError> {
        if query.is_empty() {
            return Err(SerializableError::new(
                codes::WORKSPACE_REPLACE_INVALID_REQUEST,
                "query is required",
            ));
        }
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
                codes::WORKSPACE_REPLACE_REGEX_INVALID,
                format!("invalid regex: {e}"),
            )
        })?;
        Ok(Self {
            regex,
            replacement: replacement.to_string(),
            expand_groups: is_regex,
        })
    }

    /// 命中数；超过 [`REPLACE_MAX_HITS_PER_FILE`] 时返回结构化错误而不是
    /// 静默截断替换（截断替换会产出"部分替换"的危险半成品文件）。
    pub fn count_hits(&self, text: &str) -> Result<usize, SerializableError> {
        let mut count = 0usize;
        for _ in self.regex.find_iter(text) {
            count += 1;
            if count > REPLACE_MAX_HITS_PER_FILE {
                return Err(SerializableError::new(
                    codes::WORKSPACE_REPLACE_TOO_MANY_HITS,
                    format!("more than {REPLACE_MAX_HITS_PER_FILE} hits in a single file"),
                ));
            }
        }
        Ok(count)
    }

    pub fn apply(&self, text: &str) -> String {
        if self.expand_groups {
            self.regex
                .replace_all(text, self.replacement.as_str())
                .into_owned()
        } else {
            self.regex
                .replace_all(text, NoExpand(&self.replacement))
                .into_owned()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn literal_mode_does_not_expand_dollar_signs() {
        let engine = ReplaceEngine::build("foo", "$1 literally", false, false, false).unwrap();
        assert_eq!(engine.apply("foo bar"), "$1 literally bar");
    }

    #[test]
    fn regex_mode_expands_capture_groups() {
        let engine = ReplaceEngine::build(r"(\w+)@(\w+)", "$2@$1", false, false, true).unwrap();
        assert_eq!(engine.apply("user@host"), "host@user");
    }

    #[test]
    fn whole_word_only_replaces_exact_word() {
        let engine = ReplaceEngine::build("cat", "dog", true, true, false).unwrap();
        assert_eq!(engine.apply("cat concatenate cat"), "dog concatenate dog");
    }

    #[test]
    fn count_hits_matches_apply_occurrences() {
        let engine = ReplaceEngine::build("a", "b", true, false, false).unwrap();
        assert_eq!(engine.count_hits("banana").unwrap(), 3);
    }

    #[test]
    fn count_hits_rejects_pathological_match_counts() {
        let engine = ReplaceEngine::build("a", "b", true, false, false).unwrap();
        let huge = "a".repeat(REPLACE_MAX_HITS_PER_FILE + 10);
        let err = engine.count_hits(&huge).unwrap_err();
        assert_eq!(err.code, codes::WORKSPACE_REPLACE_TOO_MANY_HITS);
    }

    #[test]
    fn invalid_regex_is_rejected_with_structured_error() {
        let err = ReplaceEngine::build("(unterminated", "x", false, false, true).unwrap_err();
        assert_eq!(err.code, codes::WORKSPACE_REPLACE_REGEX_INVALID);
    }
}
