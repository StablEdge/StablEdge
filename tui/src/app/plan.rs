//! 方案卡的交互（计划模式，对照图形版 `PlanCard.tsx` + `planActions.ts`）：
//! 停靠在输入框上方的待确认方案卡、确认执行、修改方案、逐条回答待定问题、轮末收尾。
//!
//! 方案键只在方案卡拿着焦点时生效：没有在跑的轮次、没有审批 / 提问卡、没有浮层、卡没收起、
//! 对话流里最后一张方案卡还在待确认。输入框里有字时 Enter 照常发消息。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::Value;

use super::App;
use crate::i18n::{t, tf};
use crate::mode::Mode;
use crate::plan::PlanStatus;
use crate::protocol::frames;
use crate::turn_extras::TurnSendExtras;

/// 方案卡占着输入框时在填什么。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanInput {
    /// 写修改意见（Enter 发一轮计划模式的修订）。
    Revise,
    /// 回答第几道待定问题。
    Answer(usize),
}

#[derive(Default)]
pub struct PlanUi {
    /// Esc 收起了方案卡（输入框为空时 Enter 重新展开）。
    pub folded: bool,
    pub input: Option<PlanInput>,
    /// 选中第几道待定问题。
    pub cursor: usize,
    /// 本轮确认执行的方案 id（轮末据此收尾）。
    executing: Vec<String>,
    /// 本轮给出过待确认的方案（没给出的轮次结束后收起旧卡）。
    offered: bool,
}

fn plain_enter(key: &KeyEvent) -> bool {
    key.code == KeyCode::Enter
        && !key
            .modifiers
            .intersects(KeyModifiers::SHIFT | KeyModifiers::ALT)
}

impl App {
    /// 方案卡此刻能不能接键、能不能停靠：能就返回它在对话流里的位置。
    pub fn plan_ready(&self) -> Option<usize> {
        let busy = self.turn.is_some()
            || !self.prompts.is_empty()
            || self.overlay.is_some()
            || self.disconnected;
        if busy {
            return None;
        }
        self.transcript.actionable_plan()
    }

    /// 停靠着、拿着焦点的方案卡。
    pub fn focused_plan(&self) -> Option<usize> {
        self.plan_ready().filter(|_| !self.plan.folded)
    }

    /// 方案键；返回 true 表示处理了。
    pub(super) fn plan_key(&mut self, key: KeyEvent) -> bool {
        if self.plan.folded && plain_enter(&key) && self.editor.is_empty() {
            if self.plan_ready().is_some() {
                self.plan.folded = false;
                return true;
            }
            return false;
        }
        let Some(index) = self.focused_plan() else {
            self.plan.input = None;
            return false;
        };
        match self.plan.input {
            Some(input) => self.plan_input_key(index, input, key),
            None if self.editor.is_empty() => self.plan_idle_key(index, key),
            None => false,
        }
    }

    fn plan_idle_key(&mut self, index: usize, key: KeyEvent) -> bool {
        let Some(card) = self.transcript.plan_at(index) else {
            return false;
        };
        let questions = card.questions.len();
        let can_execute = card.can_execute();
        let first_open = card.unanswered();
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Enter if plain_enter(&key) => match (can_execute, first_open) {
                (true, _) => self.execute_plan(index),
                (false, Some(i)) => self.start_answer(index, i),
                (false, None) => {}
            },
            KeyCode::Up if questions > 0 => self.plan.cursor = self.plan.cursor.saturating_sub(1),
            KeyCode::Down if questions > 0 => {
                self.plan.cursor = (self.plan.cursor + 1).min(questions - 1);
            }
            KeyCode::Tab if questions > 0 => {
                let i = self.plan.cursor.min(questions - 1);
                self.start_answer(index, i);
            }
            KeyCode::Char('r' | 'R') if ctrl => self.plan.input = Some(PlanInput::Revise),
            KeyCode::Esc => self.plan.folded = true,
            _ => return false,
        }
        true
    }

    fn plan_input_key(&mut self, index: usize, input: PlanInput, key: KeyEvent) -> bool {
        if key.code == KeyCode::Esc {
            self.plan.input = None;
            self.editor.clear();
            return true;
        }
        if !plain_enter(&key) {
            return false;
        }
        match input {
            PlanInput::Answer(i) => self.save_answer(index, i),
            PlanInput::Revise => {
                if self.editor.plain().trim().is_empty() {
                    self.flash(t("tui:plan.reviseEmpty"));
                } else {
                    let text = self.editor.take().text;
                    self.revise_plan(index, text);
                }
            }
        }
        true
    }

    /// 开始回答第 `i` 题：输入框换成这道题已有的回答。
    fn start_answer(&mut self, index: usize, i: usize) {
        let answer = self
            .transcript
            .plan_at(index)
            .and_then(|card| card.answers.get(i).cloned())
            .unwrap_or_default();
        self.plan.cursor = i;
        self.plan.input = Some(PlanInput::Answer(i));
        self.editor.set_text(&answer);
    }

    /// 存下第 `i` 题的回答（清空就是撤回），跳到下一道没答的题。
    fn save_answer(&mut self, index: usize, i: usize) {
        let answer = self.editor.plain().trim().to_owned();
        self.editor.clear();
        let next = match self.transcript.plan_at_mut(index) {
            Some(card) => {
                if let Some(slot) = card.answers.get_mut(i) {
                    *slot = answer;
                }
                card.unanswered()
            }
            None => None,
        };
        match next {
            Some(j) => self.start_answer(index, j),
            None => {
                self.plan.input = None;
                self.flash(t("tui:plan.allAnswered"));
            }
        }
    }

    /// 确认执行（同 `planActions.ts::executePlan`）：切到 Agent Lite，正文是原始需求，
    /// `plan_context` 是方案并上卡上答案，用户气泡显示「执行方案」；卡先置执行中，发不出去回退。
    pub(super) fn execute_plan(&mut self, index: usize) {
        let Some(card) = self.transcript.plan_at(index).filter(|c| c.can_execute()) else {
            return;
        };
        let id = card.id.clone();
        let text = card.execute_request();
        let extras = TurnSendExtras {
            plan_context: Some(card.execute_context()),
            display_text: Some(t("chat:plan.executeDisplay")),
            ..TurnSendExtras::default()
        };
        self.modes.current = Mode::AgentLite;
        self.modes.thread_kind = None;
        self.transcript.set_plan_status(&id, PlanStatus::Executing);
        self.plan.input = None;
        self.send_turn_with(&text, extras);
        if self.turn.is_some() {
            if !self.plan.executing.contains(&id) {
                self.plan.executing.push(id);
            }
        } else {
            self.transcript.set_plan_status(&id, PlanStatus::Awaiting);
            // 被拒时宿主把原始需求放回了输入框；方案卡上的操作不需要它。
            if self.editor.plain() == text {
                self.editor.clear();
            }
        }
    }

    /// 修改方案（同 `buildRevisePlanContext`）：切到计划模式，正文是修改意见。
    fn revise_plan(&mut self, index: usize, text: String) {
        let Some(card) = self.transcript.plan_at(index) else {
            return;
        };
        let extras = TurnSendExtras {
            plan_context: Some(card.revise_context()),
            ..TurnSendExtras::default()
        };
        self.modes.current = Mode::Plan;
        self.modes.thread_kind = None;
        self.send_turn_with(&text, extras);
        if self.turn.is_some() {
            self.plan.input = None;
        } else if self.editor.is_empty() {
            self.editor.set_text(&text);
        }
    }

    /// 流里的方案帧：给出待确认方案时展开卡、回到第一题；执行开始记下方案 id。
    pub(super) fn plan_frame(&mut self, kind: &str, frame: &Value) {
        match kind {
            frames::PLAN_DONE | frames::AWAIT_USER_CONFIRM => {
                self.plan.folded = false;
                self.plan.input = None;
                self.plan.cursor = 0;
                self.plan.offered = true;
            }
            frames::PLAN_EXECUTE_STARTED => {
                let id = frame
                    .pointer("/plan/plan_id")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if !id.is_empty() && !self.plan.executing.iter().any(|e| e == id) {
                    self.plan.executing.push(id.to_owned());
                }
            }
            _ => {}
        }
    }

    /// 轮末：本轮执行的方案收尾（成功交出、中止 / 出错回到待确认）；本轮没给出方案就收起旧卡。
    pub(super) fn plan_turn_end(&mut self, succeeded: bool) {
        let executed = std::mem::take(&mut self.plan.executing);
        self.transcript.settle_plans(&executed, succeeded);
        if !std::mem::take(&mut self.plan.offered) {
            self.plan.folded = true;
        }
        self.plan.input = None;
    }

    /// 打开对话后：最后一轮里有待确认方案才展开，更早的收起。
    pub(super) fn reset_plan(&mut self, last_turn: usize) {
        self.plan = PlanUi::default();
        self.plan.folded = self.plan_ready().is_none_or(|i| i < last_turn);
    }

    /// 输入框占位：在回答 / 修改时说明在填什么；卡收起时提示怎么展开。
    pub fn plan_placeholder(&self) -> Option<String> {
        let index = self.plan_ready()?;
        if self.plan.folded {
            return Some(t("tui:plan.unfold"));
        }
        let card = self.transcript.plan_at(index)?;
        match self.plan.input? {
            PlanInput::Revise => Some(t("chat:plan.revisePlaceholder")),
            PlanInput::Answer(i) => {
                let question = card.questions.get(i)?;
                let at = (i + 1).to_string();
                let total = card.questions.len().to_string();
                Some(tf(
                    "tui:plan.answering",
                    &[("index", &at), ("total", &total), ("question", question)],
                ))
            }
        }
    }

    /// 提示行：方案卡拿着焦点时的按键说明（键，说明）。
    pub fn plan_hints(&self) -> Option<Vec<(&'static str, String)>> {
        let card = self.transcript.plan_at(self.focused_plan()?)?;
        let g = self.theme.glyphs();
        let cancel = ("Esc", t("chat:plan.reviseCancel"));
        let pairs = match self.plan.input {
            Some(PlanInput::Revise) => vec![("Enter", t("chat:plan.reviseSubmit")), cancel],
            Some(PlanInput::Answer(i)) => {
                let more = card
                    .answers
                    .iter()
                    .enumerate()
                    .any(|(j, a)| j != i && a.trim().is_empty());
                let save = if more {
                    "tui:plan.key.answerNext"
                } else {
                    "tui:plan.key.save"
                };
                vec![("Enter", t(save)), cancel]
            }
            None => {
                let mut pairs = Vec::new();
                let has_questions = !card.questions.is_empty();
                if has_questions {
                    pairs.push((g.arrows_ud, t("tui:plan.key.select")));
                }
                if card.can_execute() {
                    pairs.push(("Enter", t("chat:plan.execute")));
                } else if card.unanswered().is_some() {
                    pairs.push(("Enter", t("tui:plan.key.answer")));
                }
                if has_questions {
                    pairs.push(("Tab", t("tui:plan.key.answer")));
                }
                pairs.push(("Ctrl+R", t("chat:plan.revise")));
                pairs.push(("Esc", t("tui:todo.collapse")));
                pairs
            }
        };
        Some(pairs)
    }
}
