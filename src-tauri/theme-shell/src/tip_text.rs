//! 悬停文本拼装：第一行「名称 · 作者 · 版本」，第二行描述，每行截到固定字数。

use crate::constants::{
    MAX_TIP_LINE_CHARS, PATH_SEPARATORS, TIP_ELLIPSIS, TIP_INNER_SPACE, TIP_LINE_BREAK,
    TIP_SEPARATOR,
};
use stabledge_theme_peek::ThemeSummary;

/// 名称和描述按 `locale` 取本地化（theme-peek 负责回落到主语言或任意一个）。全空时返回 `None`。
pub fn compose(summary: &ThemeSummary, locale: &str) -> Option<String> {
    let parts: Vec<String> = [
        summary.localized_name(locale),
        summary.author.as_deref(),
        summary.version.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(single_line)
    .filter(|part| !part.is_empty())
    .collect();
    let title = truncate(&parts.join(TIP_SEPARATOR), MAX_TIP_LINE_CHARS);
    let description = summary
        .localized_description(locale)
        .map(single_line)
        .filter(|text| !text.is_empty())
        .map(|text| truncate(&text, MAX_TIP_LINE_CHARS));
    let mut tip = title;
    if let Some(description) = description {
        if !tip.is_empty() {
            tip.push(TIP_LINE_BREAK);
        }
        tip.push_str(&description);
    }
    (!tip.is_empty()).then_some(tip)
}

/// 读不了或不读的文件（网络盘、云占位、超时等）只显示文件名。
pub fn generic(path: &str) -> Option<String> {
    path.rsplit(PATH_SEPARATORS.as_slice())
        .next()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
}

/// 包里的换行和多余空白压成一个空格：提示框固定两行，避免被描述撑成一大块。
fn single_line(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(TIP_INNER_SPACE)
}

pub fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    text.chars()
        .take(max_chars.saturating_sub(1))
        .chain(std::iter::once(TIP_ELLIPSIS))
        .collect()
}
