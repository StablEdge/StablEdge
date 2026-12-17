//! 提问帧分流和表单类卡片（密钥卡、确认卡）的按键 / 粘贴入口：`hitl` 只在分派处调这里。
//!
//! 每道题按顺序判断：
//! 1. 整张卡都是宿主能执行的确认卡（t1f）：逐张看卡、建确认卡（`confirm_cards`），不再建提问卡；
//! 2. 普通文字题：留给人答；
//! 3. 密钥类 6 种、宿主列了 `question.secret_input`：建密钥卡，提问卡里这道题占位为拒绝标记（宿主
//!    `turn.answer` 时换成登记表里的结果）；整张卡都是密钥题时宿主自己作答，不建提问卡；
//! 4. 其余（宿主没有能力、老宿主上的转发卡、以后的新种类）：宿主声明了 `question.unsupported_marker`
//!    回「处理不了」标记，否则按拒绝表代答（终端版小修复），都提示到图形版处理。宿主列了
//!    `question.confirm.share` 时转发卡在第 1 步就交给确认卡了。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;

use super::{Kind, SecretCard};
use crate::app::App;
use crate::hitl::{Prompt, Question};
use crate::prompts;
use crate::protocol::account::actions;
use crate::protocol::host_info;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 终端答不了的这道题给用户的提示。
pub(crate) fn gui_hint(question: &Value, unsupported: bool) -> String {
    let title = text(question, "question");
    if Kind::parse(prompts::input_kind(question)).is_some() {
        t!("tui:secret.hostTooOld", question = title)
    } else if unsupported {
        t!("tui:chat.question.needsGuiUnsupported", question = title)
    } else {
        t!("tui:chat.question.needsGui", question = title)
    }
}

impl App {
    /// 一张提问卡里每道题的预设作答（`None` 要人答）；返回 `None` 表示整张卡已经交给密钥卡 /
    /// 确认卡，不建提问卡。
    pub(crate) fn route_questions(
        &mut self,
        frame: &Value,
        questions: &[Value],
    ) -> Option<Vec<Option<Value>>> {
        let question_id = text(frame, "question_id");
        if self.open_confirm_cards(question_id, questions) {
            return None;
        }
        let secret_ok = self.host.has(host_info::QUESTION_SECRET_INPUT);
        let unsupported = self.host.has(host_info::QUESTION_UNSUPPORTED_MARKER);
        let mut preset = Vec::with_capacity(questions.len());
        let mut cards = Vec::new();
        for q in questions {
            if !prompts::needs_gui(q) {
                preset.push(None);
                continue;
            }
            if let Some(card) = SecretCard::new(question_id, q).filter(|_| secret_ok) {
                preset.push(Some(prompts::registered_answer(q)));
                cards.push(card);
                continue;
            }
            self.warn(gui_hint(q, unsupported));
            preset.push(Some(prompts::preset_for(q, unsupported)));
        }
        let all_secret = !cards.is_empty() && cards.len() == questions.len();
        for card in cards {
            self.prompts.push_back(Prompt::Secret(Box::new(card)));
            self.card_folded = false;
        }
        (!all_secret).then_some(preset)
    }

    /// 要人答的题都答完了：同一次提问还有密钥卡没了结，就把这份作答挂在那张卡上，等它们都了结再交
    /// （宿主才有结果可换）；没有就原样还回去，马上交。
    pub(crate) fn defer_question(&mut self, question: Question) -> Option<Question> {
        let holder = self.prompts.iter_mut().find_map(|prompt| match prompt {
            Prompt::Secret(card) if card.question_id == question.question_id => Some(card),
            _ => None,
        });
        match holder {
            Some(card) => {
                card.deferred = Some(Box::new(question));
                None
            }
            None => Some(question),
        }
    }

    /// 队首是密钥卡或确认卡时的按键；别的卡返回 `None`（交给 `hitl::card_key` 原来的分派）。
    pub(crate) fn form_card_key(&mut self, key: KeyEvent) -> Option<bool> {
        match self.prompts.front() {
            Some(Prompt::Secret(_)) => {}
            Some(Prompt::Confirm(_)) => return Some(self.confirm_key(key)),
            _ => return None,
        }
        let Some(Prompt::Secret(mut card)) = self.prompts.pop_front() else {
            return None;
        };
        if key.code == KeyCode::Esc {
            self.card_folded = true;
            self.prompts.push_front(Prompt::Secret(card));
            return Some(true);
        }
        let (handled, action) = secret_key(&mut card, key);
        match action {
            Some(action) => self.submit_secret(card, action),
            None => self.prompts.push_front(Prompt::Secret(card)),
        }
        Some(handled)
    }

    /// 粘贴进展开的表单卡（掩码框照样只显示掩码）；没接住返回 false。
    pub(crate) fn card_paste(&mut self, pasted: &str) -> bool {
        if self.card_folded {
            return false;
        }
        match self.prompts.front_mut() {
            Some(Prompt::Secret(card)) if !card.on_buttons() => {
                let at = card.focus;
                let clean = pasted.chars().filter(|c| !c.is_control());
                card.inputs[at].value.extend(clean);
                card.error = None;
                true
            }
            Some(Prompt::Confirm(card)) => card.paste(pasted),
            _ => false,
        }
    }
}

/// 密钥卡的按键（纯函数）：返回（处理了没有，要提交的动作）。
pub(crate) fn secret_key(card: &mut SecretCard, key: KeyEvent) -> (bool, Option<&'static str>) {
    let last = card.inputs.len();
    if key.modifiers.contains(KeyModifiers::CONTROL) {
        if key.code != KeyCode::Char('r') {
            return (false, None);
        }
        card.reveal = !card.reveal;
        return (true, None);
    }
    match key.code {
        KeyCode::Up | KeyCode::BackTab => card.focus = card.focus.saturating_sub(1),
        KeyCode::Down | KeyCode::Tab => card.focus = (card.focus + 1).min(last),
        KeyCode::Left if card.on_buttons() => card.choice = 0,
        KeyCode::Right if card.on_buttons() => card.choice = 1,
        KeyCode::Enter if card.on_buttons() => {
            let action = if card.choice == 0 {
                card.kind.action()
            } else {
                actions::DECLINE
            };
            return (true, Some(action));
        }
        KeyCode::Enter => card.focus += 1,
        KeyCode::Backspace if !card.on_buttons() => {
            card.inputs[card.focus].value.pop();
        }
        KeyCode::Char(c) if !card.on_buttons() => {
            card.inputs[card.focus].value.push(c);
            card.error = None;
        }
        _ => return (false, None),
    }
    (true, None)
}
