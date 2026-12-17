//! 轮次中途要人回答的帧（设计稿 §3）：工具审批卡、Agent 提问卡。按到达顺序排队，一次问一个；
//! 这里管状态和按键，画在 `ui::cards`。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use crate::app::App;
use crate::prompts::{self, option_labels};
use crate::protocol::{methods, scopes};

pub struct Approval {
    pub approval_id: String,
    pub tool_name: String,
    pub input: Value,
    pub turn_wide: bool,
    /// 选中第几个按钮。
    pub choice: usize,
}

/// 审批卡上的一个按钮。
pub struct Button {
    pub key: char,
    pub label: String,
    pub approved: bool,
    pub scope: &'static str,
}

impl Approval {
    pub fn buttons(&self) -> Vec<Button> {
        let mut out = vec![
            Button {
                key: 'Y',
                label: t!("tui:chat.approval.allowOnce"),
                approved: true,
                scope: scopes::ONCE,
            },
            Button {
                key: 'A',
                label: t!("tui:chat.approval.allowCategory", tool = self.tool_name),
                approved: true,
                scope: scopes::CATEGORY,
            },
        ];
        if self.turn_wide {
            out.push(Button {
                key: 'T',
                label: t!("tui:chat.approval.allowTurn"),
                approved: true,
                scope: scopes::TURN,
            });
        }
        out.push(Button {
            key: 'N',
            label: t!("tui:chat.approval.deny"),
            approved: false,
            scope: scopes::ONCE,
        });
        out
    }
}

/// 一道题的作答状态。
#[derive(Default, Clone)]
pub struct Answering {
    /// 光标在第几项；等于选项数时在「其他」。
    pub cursor: usize,
    pub picked: Vec<bool>,
    pub other: String,
}

pub struct Question {
    pub question_id: String,
    pub questions: Vec<Value>,
    /// 需要图形版的题已经自动答了：`Some(答案)`。
    pub preset: Vec<Option<Value>>,
    pub state: Vec<Answering>,
    /// 当前第几题（只在要人答的题之间走）。
    pub index: usize,
}

impl Question {
    /// 要人答的题的下标。
    pub fn open(&self) -> Vec<usize> {
        (0..self.questions.len())
            .filter(|&i| self.preset[i].is_none())
            .collect()
    }

    pub fn multiple(&self, i: usize) -> bool {
        self.questions[i]
            .get("allow_multiple")
            .and_then(Value::as_bool)
            == Some(true)
    }

    fn answer(&self, i: usize) -> Value {
        if let Some(preset) = &self.preset[i] {
            return preset.clone();
        }
        let labels = option_labels(&self.questions[i]);
        let st = &self.state[i];
        let selected: Vec<&str> = labels
            .iter()
            .zip(&st.picked)
            .filter(|(_, p)| **p)
            .map(|(l, _)| l.as_str())
            .collect();
        json!({
            "question_id": self.questions[i].get("id").cloned().unwrap_or_default(),
            "selected": selected,
            "free_text": st.other.trim(),
        })
    }
}

pub enum Prompt {
    Approval(Approval),
    Question(Question),
    /// 密钥类题的掩码表单 / 确认（`secret_cards`）。
    Secret(Box<crate::secret_cards::SecretCard>),
    /// 宿主执行的确认卡（`confirm_cards`）。
    Confirm(Box<crate::confirm_cards::ConfirmCard>),
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

impl App {
    pub fn take_approval(&mut self, frame: &Value) {
        let input = crate::summary::parse_input(&frame["tool_input"]);
        self.prompts.push_back(Prompt::Approval(Approval {
            approval_id: s(frame, "approval_id").to_owned(),
            tool_name: s(frame, "tool_name").to_owned(),
            input,
            turn_wide: frame.get("turn_wide_allowed").and_then(Value::as_bool) == Some(true),
            choice: 0,
        }));
        self.card_folded = false;
    }

    pub fn take_question(&mut self, frame: &Value) {
        let questions = frame
            .get("questions")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if questions.is_empty() {
            return;
        }
        // 宿主开着窗口也照样代答：提问帧只推给发起这一轮的连接，终端起的轮次图形版窗口里看不到这张卡，
        // 留着不答只会挂到超时。每道题怎么分流见 `secret_cards::route`。
        let Some(preset) = self.route_questions(frame, &questions) else {
            return;
        };
        let state = questions
            .iter()
            .map(|q| Answering {
                picked: vec![false; option_labels(q).len()],
                ..Answering::default()
            })
            .collect();
        let question = Question {
            question_id: s(frame, "question_id").to_owned(),
            questions,
            preset,
            state,
            index: 0,
        };
        if question.open().is_empty() {
            if let Some(question) = self.defer_question(question) {
                self.submit_question(question);
            }
            return;
        }
        self.prompts.push_back(Prompt::Question(question));
        self.card_folded = false;
    }

    /// sidecar 没收下（`success:false`）时：带了「处理不了」标记的改回拒绝表重交一次；仍不收就提示，
    /// 还有要人答的题就把卡放回去，不让它悄悄消失。
    pub(crate) fn submit_question(&mut self, mut q: Question) {
        let answers: Vec<Value> = (0..q.questions.len()).map(|i| q.answer(i)).collect();
        let params = json!({ "question_id": q.question_id, "answers": answers });
        match self.call(methods::TURN_ANSWER, params) {
            Ok(reply) if prompts::answer_rejected(&reply) => {
                if prompts::downgrade(&q.questions, &mut q.preset) {
                    return self.submit_question(q);
                }
                self.warn(t!("tui:chat.question.rejected"));
                if !q.open().is_empty() {
                    self.prompts.push_front(Prompt::Question(q));
                    self.card_folded = false;
                }
            }
            Ok(_) => {}
            Err(error) => self.fail(&error),
        }
    }

    fn approve(&mut self, a: &Approval, pick: usize) {
        let buttons = a.buttons();
        let Some(b) = buttons.get(pick) else {
            return;
        };
        let params = json!({
            "approval_id": a.approval_id, "approved": b.approved,
            "tool_name": a.tool_name, "scope": b.scope,
        });
        self.transcript.resume_waiting();
        if let Err(error) = self.call(methods::TURN_APPROVE, params) {
            self.fail(&error);
        }
    }

    /// 卡片展开时的按键；返回 false 表示没处理（交给全局键）。
    pub fn card_key(&mut self, key: KeyEvent) -> bool {
        if let Some(handled) = self.form_card_key(key) {
            return handled;
        }
        let Some(mut prompt) = self.prompts.pop_front() else {
            return false;
        };
        let (handled, done) = match &mut prompt {
            Prompt::Approval(a) => approval_key(a, key),
            Prompt::Question(q) => question_key(q, key),
            _ => (false, None),
        };
        if key.code == KeyCode::Esc {
            self.card_folded = true;
        }
        match (done, prompt) {
            (Some(pick), Prompt::Approval(a)) => self.approve(&a, pick),
            (Some(_), Prompt::Question(q)) => self.submit_question(q),
            (_, prompt) => self.prompts.push_front(prompt),
        }
        handled
    }
}

/// 返回（处理了没有，确认了第几个按钮）。
fn approval_key(a: &mut Approval, key: KeyEvent) -> (bool, Option<usize>) {
    let buttons = a.buttons();
    match key.code {
        KeyCode::Left => a.choice = a.choice.saturating_sub(1),
        KeyCode::Right => a.choice = (a.choice + 1).min(buttons.len() - 1),
        KeyCode::Enter => return (true, Some(a.choice)),
        KeyCode::Esc => {}
        KeyCode::Char(c) if key.modifiers.difference(KeyModifiers::SHIFT).is_empty() => {
            let hit = buttons.iter().position(|b| b.key == c.to_ascii_uppercase());
            return (hit.is_some(), hit);
        }
        _ => return (false, None),
    }
    (true, None)
}

/// 返回（处理了没有，全部答完要提交时 `Some(_)`）。
fn question_key(q: &mut Question, key: KeyEvent) -> (bool, Option<usize>) {
    let open = q.open();
    let at = open[q.index.min(open.len() - 1)];
    let options = q.state[at].picked.len();
    let multiple = q.multiple(at);
    let st = &mut q.state[at];
    let pick = |st: &mut Answering, i: usize| {
        if multiple {
            st.picked[i] = !st.picked[i];
        } else {
            st.picked.iter_mut().for_each(|p| *p = false);
            st.picked[i] = true;
        }
        st.cursor = i;
    };
    let next = |q: &mut Question| {
        if q.index + 1 < open.len() {
            q.index += 1;
            None
        } else {
            Some(0)
        }
    };
    match key.code {
        KeyCode::Up => st.cursor = st.cursor.saturating_sub(1),
        KeyCode::Down => st.cursor = (st.cursor + 1).min(options),
        KeyCode::Tab => q.index = (q.index + 1) % open.len(),
        KeyCode::BackTab => q.index = (q.index + open.len() - 1) % open.len(),
        KeyCode::Char(' ') if st.cursor < options => pick(st, st.cursor),
        KeyCode::Enter => {
            if st.cursor < options && !(multiple && st.picked.iter().any(|p| *p)) {
                pick(st, st.cursor);
            }
            return (true, next(q));
        }
        KeyCode::Backspace => {
            st.other.pop();
            st.cursor = options;
        }
        KeyCode::Esc => {}
        KeyCode::Char(c) if key.modifiers.contains(KeyModifiers::CONTROL) => {
            let _ = c;
            return (false, None);
        }
        KeyCode::Char(c) if st.other.is_empty() && c.is_ascii_digit() => {
            let n = c.to_digit(10).unwrap_or(0) as usize;
            if (1..=options).contains(&n) {
                pick(st, n - 1);
                if !multiple {
                    return (true, next(q));
                }
            } else {
                st.other.push(c);
                st.cursor = options;
            }
        }
        KeyCode::Char(c) => {
            st.other.push(c);
            st.cursor = options;
            if !multiple {
                st.picked.iter_mut().for_each(|p| *p = false);
            }
        }
        _ => return (false, None),
    }
    (true, None)
}
