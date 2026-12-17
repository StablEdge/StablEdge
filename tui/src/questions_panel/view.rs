//! `/questions` 的画法：每个问题一行（标题，右边是哪个主对话问的）；下方是光标所在问题的正文和
//! 编号的选项，回答时输入编号即可。

use serde_json::Value;

use super::{options_of, QuestionsPanel};
use crate::i18n::t;
use crate::issues_panel::prompt::{prompt_footer, prompt_hints};
use crate::issues_panel::{banner, list_hints, SEP};
use crate::protocol::issues::question as q;
use crate::sync_panels::form::item_row;
use crate::sync_panels::{s, Row, View};
use crate::theme::{Glyphs, Tone};

/// 正文最多显示几行。
const BODY_LINES: usize = 6;

impl QuestionsPanel {
    pub fn view(&self, g: &Glyphs) -> View {
        let rows: Vec<Row> = self.items.iter().map(question_row).collect();
        let cursor = item_row(&rows, self.cursor);
        let footer = prompt_footer(&self.prompt)
            .map(|lines| {
                // 回答时也留着选项，好照着编号输入。
                let mut out = self.current().map(option_lines).unwrap_or_default();
                out.extend(lines);
                out
            })
            .unwrap_or_else(|| self.current().map(question_footer).unwrap_or_default());
        View {
            title: t("tui:questions.title"),
            tabs: Vec::new(),
            banner: banner(&self.error, None),
            rows,
            cursor,
            empty: t("tui:questions.empty"),
            footer,
            hints: prompt_hints(&self.prompt).unwrap_or_else(|| {
                list_hints(
                    g,
                    &[
                        ("Enter / A", "tui:questions.answer"),
                        ("V", "tui:questions.void"),
                    ],
                )
            }),
        }
    }
}

/// 列表一行：问题标题；右边是主对话名（再带上来源对话名）。
fn question_row(item: &Value) -> Row {
    let right = [s(item, q::MASTER_TITLE), s(item, q::SOURCE_THREAD_TITLE)]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(SEP);
    Row::item(s(&item[q::QUESTION], q::TITLE), right, Tone::Strong)
}

/// 光标所在问题的正文和选项。
fn question_footer(question: &Value) -> Vec<(String, Tone)> {
    let mut out: Vec<(String, Tone)> = s(question, q::BODY)
        .lines()
        .take(BODY_LINES)
        .map(|line| (line.to_owned(), Tone::Muted))
        .collect();
    out.extend(option_lines(question));
    out
}

/// 「1. 选项」这样的编号行。
pub fn option_lines(question: &Value) -> Vec<(String, Tone)> {
    options_of(question)
        .iter()
        .enumerate()
        .map(|(n, option)| (format!("{}. {option}", n + 1), Tone::Accent))
        .collect()
}
