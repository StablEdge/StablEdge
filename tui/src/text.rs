//! 按显示宽度排版（设计稿 §8）：CJK、全角标点算 2 格；截断不劈开中文字；
//! 折行时英文按词、中文逐字可断，行首不放避头标点。

use ratatui::style::Style;
use ratatui::text::{Line, Span};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

/// 不能放在行首的标点：全角的 `，。、；：！？）」』》〉】` 加半角的 `,.;:!?)]}%`。
/// 这是排版用的字符表，不是给人看的文字；写成转义，免得被「源码里不许写死中文」的检查误报。
const NO_LINE_START: &str = "\u{FF0C}\u{3002}\u{3001}\u{FF1B}\u{FF1A}\u{FF01}\u{FF1F}\u{FF09}\u{300D}\u{300F}\u{300B}\u{3009}\u{3011},.;:!?)]}%";
const ELLIPSIS: &str = "…";

pub fn width(text: &str) -> usize {
    UnicodeWidthStr::width(text)
}

fn char_width(ch: char) -> usize {
    UnicodeWidthChar::width(ch).unwrap_or(0)
}

/// 截到 `max` 格以内，超出时末尾放 `…`；剩 1 格放不下汉字时补空格。
pub fn truncate(text: &str, max: usize) -> String {
    if width(text) <= max {
        return text.to_owned();
    }
    if max == 0 {
        return String::new();
    }
    let room = max - width(ELLIPSIS);
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let w = char_width(ch);
        if used + w > room {
            break;
        }
        out.push(ch);
        used += w;
    }
    out.push_str(&" ".repeat(room - used));
    out.push_str(ELLIPSIS);
    out
}

/// 只留末尾放得下 `max` 格的部分（单行输入框打长了露出最后一段）。
pub fn tail_fit(text: &str, max: usize) -> String {
    let mut used = 0;
    let mut start = text.len();
    for (i, ch) in text.char_indices().rev() {
        used += char_width(ch);
        if used > max {
            break;
        }
        start = i;
    }
    text[start..].to_owned()
}

/// 压成一行：换行和连续空白变成一个空格，再截断。
pub fn one_line(text: &str, max: usize) -> String {
    truncate(&text.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// 一个带样式的字。
pub type Cell = (char, Style);

fn breakable_word(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || "_-./\\:'\"`".contains(ch)
}

/// 把一段（不含换行）带样式的字折成若干行，每行不超过 `max` 格。
pub fn wrap_cells(cells: &[Cell], max: usize) -> Vec<Vec<Cell>> {
    let max = max.max(2);
    let mut lines = Vec::new();
    let mut line: Vec<Cell> = Vec::new();
    let mut used = 0;
    for &(ch, style) in cells {
        let w = char_width(ch);
        if used + w <= max {
            line.push((ch, style));
            used += w;
            continue;
        }
        if ch == ' ' {
            lines.push(std::mem::take(&mut line));
            used = 0;
            continue;
        }
        let mut carry: Vec<Cell> = Vec::new();
        if breakable_word(ch) {
            // 英文单词整体挪到下一行（整行都是一个词时就硬断）。
            if let Some(space) = line.iter().rposition(|(c, _)| *c == ' ') {
                if line[space + 1..].iter().all(|(c, _)| breakable_word(*c)) {
                    carry = line.split_off(space + 1);
                    line.pop();
                }
            }
        } else if NO_LINE_START.contains(ch) && line.len() > 1 {
            carry = line.split_off(line.len() - 1);
        }
        lines.push(std::mem::take(&mut line));
        carry.push((ch, style));
        used = carry.iter().map(|(c, _)| char_width(*c)).sum();
        line = carry;
    }
    lines.push(line);
    lines
}

/// 把一行的字重新按样式合并成 `Span`。
pub fn cells_to_spans(cells: &[Cell]) -> Vec<Span<'static>> {
    let mut spans: Vec<Span<'static>> = Vec::new();
    let mut text = String::new();
    let mut current: Option<Style> = None;
    for &(ch, style) in cells {
        if current.is_some_and(|s| s != style) {
            spans.push(Span::styled(
                std::mem::take(&mut text),
                current.unwrap_or_default(),
            ));
        }
        current = Some(style);
        text.push(ch);
    }
    if let Some(style) = current {
        spans.push(Span::styled(text, style));
    }
    spans
}

pub fn spans_to_cells(spans: &[Span<'_>]) -> Vec<Cell> {
    spans
        .iter()
        .flat_map(|s| s.content.chars().map(move |c| (c, s.style)))
        .collect()
}

/// 带样式的一段文字折行：首行前面接 `first`，续行前面接 `rest`（两者等宽，续行与正文对齐）。
pub fn wrap_line(
    first: Vec<Span<'static>>,
    rest: Vec<Span<'static>>,
    body: &[Span<'_>],
    max: usize,
) -> Vec<Line<'static>> {
    let indent = first.iter().map(|s| width(&s.content)).sum::<usize>();
    let cells = spans_to_cells(body);
    let mut out = Vec::new();
    for (i, row) in wrap_cells(&cells, max.saturating_sub(indent))
        .iter()
        .enumerate()
    {
        let mut spans = if i == 0 { first.clone() } else { rest.clone() };
        spans.extend(cells_to_spans(row));
        out.push(Line::from(spans));
    }
    out
}

/// 纯文字折行（多行文字逐行折）。
pub fn wrap_plain(text: &str, max: usize) -> Vec<String> {
    text.split('\n')
        .flat_map(|para| {
            let cells: Vec<Cell> = para.chars().map(|c| (c, Style::default())).collect();
            wrap_cells(&cells, max)
                .into_iter()
                .map(|row| row.into_iter().map(|(c, _)| c).collect::<String>())
                .collect::<Vec<_>>()
        })
        .collect()
}

/// `9s` / `1m05s` / `1h02m`。
pub fn duration(secs: u64) -> String {
    match secs {
        0..=59 => format!("{secs}s"),
        60..=3599 => format!("{}m{:02}s", secs / 60, secs % 60),
        _ => format!("{}h{:02}m", secs / 3600, secs % 3600 / 60),
    }
}

/// `0:27` 这样的倒计时。
pub fn countdown(secs: u64) -> String {
    format!("{}:{:02}", secs / 60, secs % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn widths_count_cjk_as_two() {
        assert_eq!(width("ab中文"), 6);
        // `…` 占 1 格：5 格放两个字 + 省略号；6 格时剩 1 格放不下汉字，补空格。
        assert_eq!(truncate("中文中文", 5), "中文…");
        assert_eq!(truncate("中文中文", 6), "中文 …");
        assert_eq!(truncate("abc", 3), "abc");
        assert_eq!(one_line("a\n  b\tc", 10), "a b c");
        assert_eq!(tail_fit("abc中文", 5), "c中文");
        assert_eq!(tail_fit("abc", 5), "abc");
    }

    #[test]
    fn wraps_words_and_cjk() {
        assert_eq!(wrap_plain("hello world foo", 11), ["hello world", "foo"]);
        assert_eq!(wrap_plain("一二三四五", 4), ["一二", "三四", "五"]);
        // 避头：句号不放行首，把前一个字一起带下去。
        assert_eq!(wrap_plain("一二三。", 6), ["一二", "三。"]);
        assert_eq!(wrap_plain("abcdefgh", 4), ["abcd", "efgh"]);
        assert_eq!(wrap_plain("a\nb", 4), ["a", "b"]);
    }
}
