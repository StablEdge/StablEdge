//! 面板里共用的两种小交互：破坏性操作的确认（[`Pending`]）和一步或几步的文字输入（[`Form`]，
//! 凭据字段遮蔽显示）。输入的值只在内存里，不写日志、不派生 `Debug`。

use crossterm::event::KeyCode;

use super::{Request, Row};
use crate::i18n::{t, tf};
use crate::theme::Tone;

/// 遮蔽显示时每个字符画成什么。
const MASK: &str = "*";
/// 输入行末尾的光标。
const CARET: &str = "_";

/// 待确认的操作：Enter / y 照发（参数里已带 `confirm: true`），Esc / n 作罢。
pub struct Pending {
    /// 「断开 X？」这样的一句（已取好语言）。
    pub text: String,
    pub request: Request,
}

pub enum PendingStep {
    Stay,
    Cancel,
    Confirm,
}

impl Pending {
    pub fn key(code: KeyCode) -> PendingStep {
        match code {
            KeyCode::Enter | KeyCode::Char('y' | 'Y') => PendingStep::Confirm,
            KeyCode::Esc | KeyCode::Char('n' | 'N') => PendingStep::Cancel,
            _ => PendingStep::Stay,
        }
    }

    pub fn footer(&self) -> Vec<(String, Tone)> {
        vec![
            (self.text.clone(), Tone::Warning),
            (t("tui:syncPanels.confirmHint"), Tone::Subtle),
        ]
    }
}

/// 一步或几步输入：每步一个标签，Enter 进下一步，最后一步 Enter 交出全部值。
pub struct Form {
    pub labels: Vec<String>,
    pub values: Vec<String>,
    pub index: usize,
    pub masked: bool,
}

pub enum FormStep {
    Stay,
    Cancel,
    Done(Vec<String>),
}

impl Form {
    pub fn new(labels: Vec<String>, masked: bool) -> Self {
        let values = vec![String::new(); labels.len()];
        Self {
            labels,
            values,
            index: 0,
            masked,
        }
    }

    /// 只有一步、带初值（改名时填上旧名）。
    pub fn single(label: String, initial: &str) -> Self {
        let mut form = Self::new(vec![label], false);
        form.values[0] = initial.to_owned();
        form
    }

    pub fn key(&mut self, code: KeyCode) -> FormStep {
        match code {
            KeyCode::Esc => return FormStep::Cancel,
            KeyCode::Enter if self.index + 1 < self.labels.len() => self.index += 1,
            KeyCode::Enter => return FormStep::Done(std::mem::take(&mut self.values)),
            KeyCode::Backspace => {
                if let Some(value) = self.values.get_mut(self.index) {
                    value.pop();
                }
            }
            KeyCode::Char(c) if !c.is_control() => {
                if let Some(value) = self.values.get_mut(self.index) {
                    value.push(c);
                }
            }
            _ => {}
        }
        FormStep::Stay
    }

    /// 输入区：已填的步骤、当前这步（带光标）、按键说明。遮蔽时只画星号。
    pub fn footer(&self) -> Vec<(String, Tone)> {
        let mut out = Vec::new();
        for (i, label) in self.labels.iter().enumerate().take(self.index + 1) {
            let value = self.values.get(i).map(String::as_str).unwrap_or_default();
            let shown = if self.masked {
                MASK.repeat(value.chars().count())
            } else {
                value.to_owned()
            };
            let caret = if i == self.index { CARET } else { "" };
            let tone = if i == self.index {
                Tone::Strong
            } else {
                Tone::Muted
            };
            out.push((format!("{label}: {shown}{caret}"), tone));
        }
        let progress = (self.index + 1).to_string();
        let total = self.labels.len().to_string();
        out.push((
            tf(
                "tui:syncPanels.formHint",
                &[("step", &progress), ("total", &total)],
            ),
            Tone::Subtle,
        ));
        out
    }
}

/// 出错说明那一行。
pub fn error_banner(error: &Option<String>) -> Option<(String, Tone)> {
    error.as_ref().map(|text| (text.clone(), Tone::Danger))
}

fn pairs(keys: &[(&str, &str)]) -> Vec<(String, String)> {
    keys.iter()
        .map(|(k, d)| ((*k).to_owned(), (*d).to_owned()))
        .collect()
}

/// 确认开着时的按键说明。
pub fn confirm_hints() -> Vec<(String, String)> {
    pairs(&[
        ("Enter / Y", "tui:syncPanels.hint.confirm"),
        ("Esc", "tui:common.keys.cancel"),
    ])
}

/// 输入开着时的按键说明。
pub fn form_hints() -> Vec<(String, String)> {
    pairs(&[
        ("Enter", "tui:syncPanels.hint.next"),
        ("Esc", "tui:common.keys.cancel"),
    ])
}

/// 列表状态下每块面板末尾都有的两项。
pub fn tail_hints() -> Vec<(String, String)> {
    pairs(&[
        ("F5", "tui:syncPanels.hint.reload"),
        ("Esc", "tui:common.keys.close"),
    ])
}

/// 光标上下移时跳过的小标题：`items` 里第 `cursor` 项落在 `rows` 的哪一行。
pub fn item_row(rows: &[Row], cursor: usize) -> Option<usize> {
    rows.iter()
        .enumerate()
        .filter(|(_, row)| !row.heading)
        .nth(cursor)
        .map(|(i, _)| i)
}
