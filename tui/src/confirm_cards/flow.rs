//! 确认卡的看卡、按键和提交（`question.confirm.prepare` / `question.confirm`）。
//! 登记点（me-strip [registry]）：转发卡的分支跟 `feature = "me"` 关掉。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use super::{after_error, all_confirmable, outcome_line, sub_id, ConfirmCard, Next, View};
use crate::app::App;
use crate::hitl::Prompt;
use crate::protocol::confirm::{fields, methods};

/// 按键的结果。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Act {
    Nothing,
    Send(&'static str),
    /// 执行中按 Enter：重新看一眼卡的状态。
    Refresh,
    /// 转发卡：按这个关键字查同事（`collab.colleagues.search`）。
    #[cfg(not(feature = "me"))]
    Search(String),
    /// 转发卡：带 `edits` 重看卡面（宿主重算预览与字节数）。
    #[cfg(not(feature = "me"))]
    Preview,
}

impl App {
    /// 整张卡都是宿主能执行的确认卡时逐张看卡、建确认卡；一张都看不了（或不是这种卡）返回 false，
    /// 交给原来的代答。
    pub(crate) fn open_confirm_cards(&mut self, question_id: &str, questions: &[Value]) -> bool {
        if !all_confirmable(&self.host, questions) {
            return false;
        }
        let mut cards = Vec::new();
        for (index, question) in questions.iter().enumerate() {
            let params = json!({ "question_id": question_id, "sub_id": sub_id(question, index) });
            match self.call(methods::QUESTION_CONFIRM_PREPARE, params) {
                Ok(view) => match ConfirmCard::from_view(&view) {
                    View::Open(card) => cards.push(card),
                    View::Resolved(marker) => {
                        self.notice(t!("tui:confirm.alreadyResolved", marker = marker));
                    }
                },
                Err(error) => self.warn(after_error_text(&error)),
            }
        }
        if cards.is_empty() {
            return false;
        }
        for card in cards {
            self.prompts.push_back(Prompt::Confirm(card));
        }
        self.card_folded = false;
        #[cfg(not(feature = "me"))]
        self.load_share_summaries();
        true
    }

    /// 队首是确认卡时的按键（`secret_cards::route::form_card_key` 转来）。
    pub(crate) fn confirm_key(&mut self, key: KeyEvent) -> bool {
        let Some(Prompt::Confirm(mut card)) = self.prompts.pop_front() else {
            return false;
        };
        if key.code == KeyCode::Esc {
            self.card_folded = true;
            self.prompts.push_front(Prompt::Confirm(card));
            return true;
        }
        let (handled, act) = confirm_card_key(&mut card, key);
        match act {
            Act::Nothing => self.prompts.push_front(Prompt::Confirm(card)),
            Act::Send(decision) => self.send_confirm(card, decision),
            Act::Refresh => self.refresh_confirm(*card),
            #[cfg(not(feature = "me"))]
            Act::Search(keyword) => self.share_search(card, &keyword),
            #[cfg(not(feature = "me"))]
            Act::Preview => self.share_preview(card),
        }
        handled
    }

    /// 发确认 / 取消。等应答时卡留在队首、显示「执行中」；应答回来时卡可能已经因为这一轮结束被清掉。
    fn send_confirm(&mut self, mut card: Box<ConfirmCard>, decision: &'static str) {
        let cancelling = decision == fields::DECISION_CANCEL;
        let mut params = json!({
            "question_id": card.question_id, "sub_id": card.sub_id, "decision": decision,
        });
        if !cancelling {
            params["edits"] = card.edits();
        }
        let (question_id, sub) = (card.question_id.clone(), card.sub_id.clone());
        card.busy = true;
        card.error = None;
        self.prompts.push_front(Prompt::Confirm(card));
        let result = self.call(methods::QUESTION_CONFIRM, params);
        let card = self.take_confirm(&question_id, &sub);
        match result {
            Ok(reply) => {
                let (warning, line) = outcome_line(&reply);
                if warning {
                    self.warn(line);
                } else {
                    self.notice(line);
                }
            }
            Err(error) => {
                if let Some(mut card) = card {
                    card.note_error(&error);
                    self.confirm_failed(card, after_error(&error, cancelling));
                } else {
                    self.warn(after_error_text(&error));
                }
            }
        }
    }

    fn confirm_failed(&mut self, mut card: Box<ConfirmCard>, next: Next) {
        card.busy = false;
        match next {
            Next::Close(line) => return self.warn(line),
            Next::Keep(line) => card.error = Some(line),
            Next::StayBusy(line) => {
                card.busy = true;
                card.error = Some(line);
            }
            Next::Field { field, text } => {
                card.focus_field(&field);
                card.error = Some(text);
            }
            Next::Unresolved { names, text } => {
                card.focus_unresolved(&names);
                card.error = Some(text);
            }
            Next::Reprepare(line) => {
                self.warn(line);
                self.refresh_confirm(*card);
                return;
            }
        }
        self.prompts.push_front(Prompt::Confirm(card));
    }

    /// 重新看卡：还开着就换成新题面（本人改过的字段丢掉）、放回队首；已处理过或看不了就收起。
    fn refresh_confirm(&mut self, card: ConfirmCard) {
        let params = json!({ "question_id": card.question_id, "sub_id": card.sub_id });
        match self.call(methods::QUESTION_CONFIRM_PREPARE, params) {
            Ok(view) => match ConfirmCard::from_view(&view) {
                View::Open(mut fresh) => {
                    fresh.error = card.error;
                    self.prompts.push_front(Prompt::Confirm(fresh));
                }
                View::Resolved(marker) => {
                    self.notice(t!("tui:confirm.alreadyResolved", marker = marker));
                }
            },
            Err(error) => self.warn(after_error_text(&error)),
        }
    }

    /// 从队里取回这张卡（等应答时它在队首，但这一轮可能已经结束、队被清了）。
    pub(super) fn take_confirm(
        &mut self,
        question_id: &str,
        sub: &str,
    ) -> Option<Box<ConfirmCard>> {
        let at = self.prompts.iter().position(
            |p| matches!(p, Prompt::Confirm(c) if c.question_id == question_id && c.sub_id == sub),
        )?;
        match self.prompts.remove(at) {
            Some(Prompt::Confirm(card)) => Some(card),
            _ => None,
        }
    }
}

/// 卡已经不在时一条错误的说明：按错误码给本端文案，宿主的 `message` 只作兜底。
pub(super) fn after_error_text(error: &crate::msg::RemoteError) -> String {
    match after_error(error, false) {
        Next::Close(line) | Next::Keep(line) | Next::StayBusy(line) | Next::Reprepare(line) => line,
        Next::Field { text, .. } | Next::Unresolved { text, .. } => text,
    }
}

/// 确认卡的按键（纯函数）：返回（处理了没有，要做什么）。
pub(super) fn confirm_card_key(card: &mut ConfirmCard, key: KeyEvent) -> (bool, Act) {
    if card.busy {
        let refresh = key.code == KeyCode::Enter;
        return (refresh, if refresh { Act::Refresh } else { Act::Nothing });
    }
    #[cfg(not(feature = "me"))]
    if card.share.is_some() {
        return super::share_keys::share_key(card, key);
    }
    let last = card.fields.len();
    if key.modifiers.contains(KeyModifiers::CONTROL) {
        let removed = key.code == KeyCode::Char('d') && card.remove_colleague();
        return (removed, Act::Nothing);
    }
    match key.code {
        KeyCode::Up | KeyCode::BackTab => card.focus = card.focus.saturating_sub(1),
        KeyCode::Down | KeyCode::Tab => card.focus = (card.focus + 1).min(last),
        KeyCode::Left if card.on_buttons() => card.choice = 0,
        KeyCode::Right if card.on_buttons() => card.choice = 1,
        KeyCode::Enter if card.on_buttons() => {
            let decision = if card.choice == 0 {
                fields::DECISION_CONFIRM
            } else {
                fields::DECISION_CANCEL
            };
            return (true, Act::Send(decision));
        }
        KeyCode::Enter => card.focus += 1,
        KeyCode::Backspace if !card.on_buttons() => {
            card.fields[card.focus].value.pop();
        }
        KeyCode::Char(c) if !card.on_buttons() => card.fields[card.focus].value.push(c),
        _ => return (false, Act::Nothing),
    }
    (true, Act::Nothing)
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
