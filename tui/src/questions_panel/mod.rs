//! `/questions`：所有主对话里等你回答的问题（等得最久的在前），卡片镜像不在这里答。
//! Enter / A 回答：输入选项编号就选那一项，别的当自由回答；V 作废：先写原因，再确认。
//! 答的时候带上看到的版本号，别处先改过时宿主回 `QUESTION_STATE_CONFLICT`，面板重拉后提示再看一遍。

mod view;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use crate::i18n::t;
use crate::issues_panel::prompt::{ask, confirm, prompt_key, write, Prompt, Step};
use crate::msg::RemoteError;
use crate::protocol::issues::{self as m, fields as f, question as q, QUESTION_STATE_CONFLICT};
use crate::sync_panels::{items_of, s, step, Action, Load, Slot};

/// 正在输入什么。
pub enum Edit {
    Answer {
        id: String,
        revision: i64,
        options: Vec<String>,
    },
    Void {
        id: String,
        revision: i64,
    },
}

pub struct QuestionsPanel {
    /// `{question, master_title, source_thread_title}`，已去掉卡片镜像。
    pub items: Vec<Value>,
    pub cursor: usize,
    pub prompt: Option<Prompt<Edit>>,
    pub error: Option<String>,
}

/// 选中项的选项（没有为空）。
pub fn options_of(question: &Value) -> Vec<String> {
    question[q::OPTIONS]
        .as_array()
        .map(|options| {
            options
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 输入的回答 → `(answer_text, answer_option)`：是某个选项的编号（从 1 起）就答那一项，
/// 否则原样当自由回答；空的不发。
pub fn answer_of(text: &str, options: &[String]) -> Option<(String, Option<String>)> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let picked = text
        .parse::<usize>()
        .ok()
        .and_then(|n| n.checked_sub(1))
        .and_then(|n| options.get(n));
    Some(match picked {
        Some(option) => (option.clone(), Some(option.clone())),
        None => (text.to_owned(), None),
    })
}

/// 版本对不上：重拉后提示这句；别的错误不换说法。
pub fn conflict_text(error: &RemoteError) -> Option<String> {
    (error.code == QUESTION_STATE_CONFLICT).then(|| t("tui:questions.conflict"))
}

impl QuestionsPanel {
    pub fn new() -> Self {
        Self {
            items: Vec::new(),
            cursor: 0,
            prompt: None,
            error: None,
        }
    }

    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        vec![Load {
            method: m::QUESTIONS_PENDING_ALL,
            params: json!({}),
            slot: Slot::Part(m::QUESTIONS_PENDING_ALL),
        }]
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => {
                self.items = items_of(&value)
                    .into_iter()
                    .filter(|item| item[q::QUESTION][q::CARD_KIND].is_null())
                    .collect();
            }
            Err(error) => self.error = Some(error),
        }
        self.cursor = self.cursor.min(self.items.len().saturating_sub(1));
    }

    /// 光标所在的问题（`ThreadQuestion`）。
    pub fn current(&self) -> Option<&Value> {
        self.items.get(self.cursor).map(|item| &item[q::QUESTION])
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        match prompt_key(&mut self.prompt, code) {
            Step::Handled(action) => return action,
            Step::Submit(values, edit) => return self.submit(values, edit),
            Step::Idle => {}
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => return Action::Close,
            KeyCode::F(5) => return Action::Reload,
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.items.len(), code);
                return Action::Stay;
            }
            _ => {}
        }
        let Some(question) = self.current() else {
            return Action::Stay;
        };
        let id = s(question, q::ID).to_owned();
        let revision = question[q::REVISION].as_i64().unwrap_or_default();
        let options = options_of(question);
        self.prompt = match code {
            KeyCode::Enter | KeyCode::Char('a') => Some(ask(
                "tui:questions.answerPrompt",
                Edit::Answer {
                    id,
                    revision,
                    options,
                },
            )),
            KeyCode::Char('v') => {
                Some(ask("tui:questions.voidReason", Edit::Void { id, revision }))
            }
            _ => None,
        };
        Action::Stay
    }

    fn submit(&mut self, values: Vec<String>, edit: Edit) -> Action {
        let text = values.into_iter().next().unwrap_or_default();
        match edit {
            Edit::Answer {
                id,
                revision,
                options,
            } => {
                let Some((answer, option)) = answer_of(&text, &options) else {
                    return Action::Stay;
                };
                let mut params = json!({
                    f::ID: id,
                    f::ANSWER_TEXT: answer,
                    f::BASE_REVISION: revision,
                });
                if let Some(option) = option {
                    params[f::ANSWER_OPTION] = Value::from(option);
                }
                Action::Call(write(m::QUESTIONS_ANSWER, params, "tui:questions.answered"))
            }
            Edit::Void { id, revision } => {
                let reason = text.trim();
                if reason.is_empty() {
                    return Action::Stay;
                }
                let params = json!({
                    f::ID: id,
                    f::REASON: reason,
                    f::BASE_REVISION: revision,
                    f::CONFIRM: true,
                });
                let text = t("tui:questions.voidConfirm");
                self.prompt = Some(confirm(
                    text,
                    m::QUESTIONS_VOID,
                    params,
                    "tui:questions.voided",
                ));
                Action::Stay
            }
        }
    }
}

impl Default for QuestionsPanel {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
#[path = "questions_panel_tests.rs"]
mod tests;
