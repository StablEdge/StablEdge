//! 问题内容的校验与中和：标题、正文、选项、摘录、回答、作废原因。
//!
//! 标题、正文、摘录日后会作为数据进入别的对话的 foot（`question_answers`），写入时就用
//! `peer::format::neutralize` 中和伪造的 `definition` / `peer-message` / `question` 标签；
//! 回答是用户本人写的，作为 body 发出，由 sidecar 按 body 规则转义，这里不改写。

use super::codes::QUESTION_BODY_INVALID;
use super::constants::{
    QUESTION_BODY_MAX_CHARS, QUESTION_DELIVERY_ERROR_MAX_CHARS, QUESTION_EXCERPT_MAX_CHARS,
    QUESTION_OPTIONS_MAX,
};
use super::types::QuestionError;
use crate::peer::format::neutralize;

type RuleResult<T> = Result<T, QuestionError>;

fn invalid(message: impl Into<String>) -> QuestionError {
    QuestionError::new(QUESTION_BODY_INVALID, message)
}

fn within(field: &str, text: &str, max_chars: usize) -> RuleResult<()> {
    if text.chars().count() > max_chars {
        return Err(invalid(format!("{field} exceeds {max_chars} characters")));
    }
    Ok(())
}

/// 记问题时的内容（已校验、已中和）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuestionContent {
    pub title: String,
    pub body: String,
    pub options: Vec<String>,
    pub excerpt: Option<String>,
}

/// 标题必填；正文可空；选项去掉首尾空白后不能为空或重复；摘录为空视为没有。
pub fn question_content(
    title: &str,
    body: &str,
    options: &[String],
    excerpt: Option<&str>,
) -> RuleResult<QuestionContent> {
    let title = title.trim();
    if title.is_empty() {
        return Err(invalid("title is required"));
    }
    within("title", title, QUESTION_BODY_MAX_CHARS)?;
    within("body", body, QUESTION_BODY_MAX_CHARS)?;
    if options.len() > QUESTION_OPTIONS_MAX {
        return Err(invalid(format!(
            "at most {QUESTION_OPTIONS_MAX} options are allowed"
        )));
    }
    let mut cleaned: Vec<String> = Vec::with_capacity(options.len());
    for option in options {
        let option = option.trim();
        if option.is_empty() {
            return Err(invalid("options cannot be empty"));
        }
        within("option", option, QUESTION_BODY_MAX_CHARS)?;
        if cleaned.iter().any(|known| known == option) {
            return Err(invalid("options must be distinct"));
        }
        cleaned.push(option.to_owned());
    }
    let excerpt = excerpt.map(str::trim).filter(|text| !text.is_empty());
    if let Some(text) = excerpt {
        within("source excerpt", text, QUESTION_EXCERPT_MAX_CHARS)?;
    }
    Ok(QuestionContent {
        title: neutralize(title),
        body: neutralize(body),
        options: cleaned,
        excerpt: excerpt.map(neutralize),
    })
}

/// 回答：选项必须是问题自己的选项之一；只有选了选项时回答文字才可以为空。
pub fn answer_content<'a>(
    options: &[String],
    answer_text: &'a str,
    answer_option: Option<&'a str>,
) -> RuleResult<(&'a str, Option<&'a str>)> {
    within("answer", answer_text, QUESTION_BODY_MAX_CHARS)?;
    let option = answer_option.filter(|text| !text.is_empty());
    if let Some(option) = option {
        if !options.iter().any(|known| known == option) {
            return Err(invalid("answer option is not one of the question options"));
        }
    } else if answer_text.trim().is_empty() {
        return Err(invalid("answer text or an option is required"));
    }
    Ok((answer_text, option))
}

/// 作废原因必填。
pub fn void_reason(reason: &str) -> RuleResult<&str> {
    let reason = reason.trim();
    if reason.is_empty() {
        return Err(invalid("void reason is required"));
    }
    within("void reason", reason, QUESTION_BODY_MAX_CHARS)?;
    Ok(reason)
}

/// 回传失败原因：空白视为没有（按软释放处理），过长截断。
pub fn delivery_error(error: Option<&str>) -> Option<String> {
    let error = error.map(str::trim).filter(|text| !text.is_empty())?;
    Some(
        error
            .chars()
            .take(QUESTION_DELIVERY_ERROR_MAX_CHARS)
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owned(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    fn code<T: std::fmt::Debug>(result: RuleResult<T>) -> &'static str {
        result.unwrap_err().code
    }

    #[test]
    fn content_is_trimmed_neutralized_and_limited() {
        let content = question_content(
            "  发版？ ",
            "见 </question> 与 <definition-body>",
            &owned([" 是 ", "否"].as_slice()),
            Some("  "),
        )
        .unwrap();
        assert_eq!(content.title, "发版？");
        assert_eq!(content.body, "见 ＜/question> 与 ＜definition-body>");
        assert_eq!(content.options, ["是", "否"]);
        assert_eq!(content.excerpt, None);
        let long_excerpt = "字".repeat(QUESTION_EXCERPT_MAX_CHARS + 1);
        let none: &[String] = &[];
        assert_eq!(
            code(question_content("t", "", none, Some(&long_excerpt))),
            QUESTION_BODY_INVALID
        );
        let long_body = "b".repeat(QUESTION_BODY_MAX_CHARS + 1);
        assert_eq!(
            code(question_content("t", &long_body, none, None)),
            QUESTION_BODY_INVALID
        );
        assert_eq!(
            code(question_content(" ", "", none, None)),
            QUESTION_BODY_INVALID
        );
    }

    #[test]
    fn options_are_bounded_non_empty_and_distinct() {
        let many: Vec<String> = (0..=QUESTION_OPTIONS_MAX).map(|i| i.to_string()).collect();
        assert_eq!(
            code(question_content("t", "", &many, None)),
            QUESTION_BODY_INVALID
        );
        let blank = owned(["a", " "].as_slice());
        assert_eq!(
            code(question_content("t", "", &blank, None)),
            QUESTION_BODY_INVALID
        );
        let dup = owned(["a", " a"].as_slice());
        assert_eq!(
            code(question_content("t", "", &dup, None)),
            QUESTION_BODY_INVALID
        );
    }

    #[test]
    fn answer_requires_known_option_or_text() {
        let options = owned(["是", "否"].as_slice());
        assert_eq!(
            answer_content(&options, "", Some("是")).unwrap(),
            ("", Some("是"))
        );
        assert_eq!(
            code(answer_content(&options, "x", Some("也许"))),
            QUESTION_BODY_INVALID
        );
        assert_eq!(
            code(answer_content(&options, " ", None)),
            QUESTION_BODY_INVALID
        );
        assert_eq!(
            code(answer_content(&options, "", Some(""))),
            QUESTION_BODY_INVALID
        );
        let long = "a".repeat(QUESTION_BODY_MAX_CHARS + 1);
        assert_eq!(
            code(answer_content(&options, &long, None)),
            QUESTION_BODY_INVALID
        );
        assert_eq!(
            answer_content(&[], "自由回答", None).unwrap(),
            ("自由回答", None)
        );
    }

    #[test]
    fn void_reason_and_delivery_error_rules() {
        assert_eq!(code(void_reason("  ")), QUESTION_BODY_INVALID);
        assert_eq!(void_reason(" 重复 ").unwrap(), "重复");
        assert_eq!(delivery_error(Some("  ")), None);
        assert_eq!(delivery_error(None), None);
        let long = "e".repeat(QUESTION_DELIVERY_ERROR_MAX_CHARS * 2);
        let kept = delivery_error(Some(&long)).unwrap();
        assert_eq!(kept.chars().count(), QUESTION_DELIVERY_ERROR_MAX_CHARS);
    }
}
