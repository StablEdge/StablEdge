//! 方案帧改进对话流：`plan_done` / `plan_execute_started` / `todo_delta`，以及历史里的方案段。
//!
//! 同一个方案 id 在对话流里只占一张卡：新版本（执行副本、步骤变化、历史里的后一段）原地换进
//! 先出现的那张卡，卡上答案留着。图形版是每段一张卡（执行副本也是一张），终端版收成一张，
//! 免得同一方案在滚动区里出现两次。

use serde_json::Value;

use super::{field, Block, Transcript};
use crate::plan::{PlanCard, PlanStatus};

const FIELD_PLAN: &str = "plan";
const FIELD_SUPERSEDES: &str = "supersedes";
const FIELD_TODO: &str = "todo";
const FIELD_PLAN_ID: &str = "plan_id";

impl Transcript {
    fn plan_index(&self, id: &str) -> Option<usize> {
        self.blocks
            .iter()
            .position(|b| matches!(b, Block::Plan(card) if card.id == id))
    }

    /// 一张方案卡进对话流：同 id 已有卡就原地换（答案保留），没有就追加。
    pub fn upsert_plan(&mut self, mut card: PlanCard) {
        match self.plan_index(&card.id) {
            Some(i) => {
                if let Some(Block::Plan(old)) = self.blocks.get_mut(i) {
                    card.keep_answers_from(old);
                    **old = card;
                }
            }
            None => {
                self.close_thinking();
                self.push(Block::Plan(Box::new(card)));
            }
        }
    }

    pub(super) fn plan_done(&mut self, frame: &Value) {
        let Some(card) = frame.get(FIELD_PLAN).and_then(PlanCard::parse) else {
            return;
        };
        let old = Some(field(frame, FIELD_SUPERSEDES))
            .filter(|old| !old.is_empty() && *old != card.id)
            .or_else(|| card.supersedes())
            .map(str::to_owned);
        if let Some(old) = old {
            self.mark_superseded(&old);
        }
        self.upsert_plan(card);
    }

    pub(super) fn plan_execute_started(&mut self, frame: &Value) {
        if let Some(mut card) = frame.get(FIELD_PLAN).and_then(PlanCard::parse) {
            card.set_status(PlanStatus::Executing);
            self.upsert_plan(card);
        }
    }

    /// 帧带了方案 id 时只并进那张卡（卡自己没 id 的也并），否则并进全部方案卡（同前端）。
    pub(super) fn plan_todo_delta(&mut self, frame: &Value) {
        let Some(todo) = frame.get(FIELD_TODO).filter(|t| t.is_object()) else {
            return;
        };
        let wanted = field(frame, FIELD_PLAN_ID);
        for block in &mut self.blocks {
            if let Block::Plan(card) = block {
                if wanted.is_empty() || card.id.is_empty() || card.id == wanted {
                    card.merge_todo(todo);
                }
            }
        }
    }

    /// 被修改后的新方案替代：除已替代的以外一律置 `superseded`。
    fn mark_superseded(&mut self, id: &str) {
        for block in &mut self.blocks {
            if let Block::Plan(card) = block {
                if card.id == id && card.status != PlanStatus::Superseded {
                    card.set_status(PlanStatus::Superseded);
                }
            }
        }
    }

    /// 把方案 `id` 的卡改成 `next`（确认执行时先置执行中，发不出去再回退）。
    pub fn set_plan_status(&mut self, id: &str, next: PlanStatus) {
        for block in &mut self.blocks {
            if let Block::Plan(card) = block {
                if card.id == id {
                    card.set_status(next);
                }
            }
        }
    }

    /// 执行轮收尾：本轮执行的、仍在执行中的非 harness 方案，成功写 `handed_off`，中止 / 出错回到
    /// 待确认（同前端 `settlePlanExecution`）。
    pub fn settle_plans(&mut self, executed: &[String], succeeded: bool) {
        let next = if succeeded {
            PlanStatus::HandedOff
        } else {
            PlanStatus::Awaiting
        };
        for block in &mut self.blocks {
            if let Block::Plan(card) = block {
                if executed.contains(&card.id)
                    && !card.harness
                    && card.status == PlanStatus::Executing
                {
                    card.set_status(next);
                }
            }
        }
    }

    /// 现在能确认的方案卡在第几块：对话流里最后一张方案卡，且还在待确认。
    pub fn actionable_plan(&self) -> Option<usize> {
        let (i, block) = self
            .blocks
            .iter()
            .enumerate()
            .rev()
            .find(|(_, b)| matches!(b, Block::Plan(_)))?;
        match block {
            Block::Plan(card) if card.executable() => Some(i),
            _ => None,
        }
    }

    pub fn plan_at(&self, i: usize) -> Option<&PlanCard> {
        match self.blocks.get(i) {
            Some(Block::Plan(card)) => Some(card.as_ref()),
            _ => None,
        }
    }

    pub fn plan_at_mut(&mut self, i: usize) -> Option<&mut PlanCard> {
        match self.blocks.get_mut(i) {
            Some(Block::Plan(card)) => Some(card.as_mut()),
            _ => None,
        }
    }

    /// 历史里的方案段（`threads.messages` 的 `plan` 字段）。
    pub fn replay_plan(&mut self, plan: Option<&Value>) {
        if let Some(card) = plan.and_then(PlanCard::parse) {
            self.upsert_plan(card);
        }
    }
}

#[cfg(test)]
#[path = "plan_tests.rs"]
mod tests;
