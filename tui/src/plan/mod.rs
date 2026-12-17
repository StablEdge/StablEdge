//! 计划模式的方案卡：数据、状态机，以及「确认执行」「修改方案」发出去的 `plan_context` 拼法。
//! 只算数据，不碰终端。
//!
//! 对照图形版（改一边要同改另一边）：
//! - 方案对象 = `entities/chat/planTypes.ts::StoredPlan`，状态取值 = `planConstants.ts::PLAN_STATUS`；
//! - 显示状态 = `planHelpers.ts::effectivePlanStatus` 加 `PlanCard.tsx` 的标签判定；
//! - 执行 = `planActions.ts::executePlan`（正文是原始需求，`plan_context` 是方案并上卡上答案）；
//! - 修改 = `planHelpers.ts::buildRevisePlanContext`（`intent = "revise"`、`revise_of = 旧方案 id`）。
//!
//! 状态机：`awaiting_confirmation` →（确认执行）`executing` →（执行轮正常结束）`handed_off`；
//! 执行轮中止 / 出错回到 `awaiting_confirmation`；修改产出新方案后旧卡 `superseded`。
//! 没有 `harnessResume` 的 `executing` 一律按 `handed_off` 显示（同图形版）。

use serde_json::{Map, Value};

use crate::transcript::{TodoItem, TodoState};

/// 执行轮原始需求为空时发给模型的正文。发给模型的，不走多语言；必须与 sidecar
/// `orchestrator.PLAN_EXECUTE_FALLBACK_REQUEST`、前端 `PLAN_EXECUTE_FALLBACK_REQUEST` 逐字一致
/// （写成转义，免得终端代码里出现中文字面量）。
pub const EXECUTE_FALLBACK_REQUEST: &str =
    "\u{8bf7}\u{6309}\u{5df2}\u{786e}\u{8ba4}\u{65b9}\u{6848}\u{5f00}\u{59cb}\u{6267}\u{884c}\u{3002}";
/// `plan_context.intent` 的「修改方案」取值（前端 `PLAN_CONTEXT_INTENT.REVISE`）。
pub const INTENT_REVISE: &str = "revise";

const FIELD_ID: &str = "plan_id";
const FIELD_TITLE: &str = "title";
const FIELD_SUMMARY: &str = "summary";
const FIELD_TODOS: &str = "todos";
const FIELD_ASSUMPTIONS: &str = "assumptions";
const FIELD_QUESTIONS: &str = "open_questions";
const FIELD_ANSWERED: &str = "answered_questions";
const FIELD_REQUEST: &str = "original_request";
const FIELD_STATUS: &str = "status";
const FIELD_HARNESS: &str = "harnessResume";
const FIELD_SUPERSEDES: &str = "supersedes";
const FIELD_INTENT: &str = "intent";
const FIELD_REVISE_OF: &str = "revise_of";
const FIELD_TODO_ID: &str = "id";

/// 方案步骤（`PlanTodo.status`）里算「做完」「进行中」的取值。
const STEP_DONE: [&str; 2] = ["completed", "completed_unverified"];
const STEP_ACTIVE: [&str; 3] = ["in_progress", "awaiting_review", "revision_required"];

/// `StoredPlan.status`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanStatus {
    Awaiting,
    Executing,
    HandedOff,
    Superseded,
    Completed,
    Abandoned,
    /// 不认识的取值：按待确认显示，但不能执行（同图形版 `isPlanExecutable`）。
    Unknown,
}

impl PlanStatus {
    pub fn from_wire(raw: &str) -> Self {
        match raw {
            "" | "awaiting_confirmation" => Self::Awaiting,
            "executing" => Self::Executing,
            "handed_off" => Self::HandedOff,
            "superseded" => Self::Superseded,
            "completed" => Self::Completed,
            "abandoned" => Self::Abandoned,
            _ => Self::Unknown,
        }
    }

    pub fn wire(self) -> &'static str {
        match self {
            Self::Awaiting | Self::Unknown => "awaiting_confirmation",
            Self::Executing => "executing",
            Self::HandedOff => "handed_off",
            Self::Superseded => "superseded",
            Self::Completed => "completed",
            Self::Abandoned => "abandoned",
        }
    }
}

/// 一张方案卡。`raw` 是宿主给的方案对象原样，执行 / 修改时据它拼 `plan_context`。
#[derive(Clone, Debug, PartialEq)]
pub struct PlanCard {
    pub raw: Value,
    pub id: String,
    pub title: String,
    pub summary: String,
    pub steps: Vec<TodoItem>,
    pub assumptions: Vec<String>,
    pub questions: Vec<String>,
    /// 卡上填的答案，与 `questions` 一一对应（只在本地，执行 / 修改时才带上）。
    pub answers: Vec<String>,
    pub status: PlanStatus,
    /// Complex 方案（带 `harnessResume`）：进度由 checkpoint 推进，收尾不改它。
    pub harness: bool,
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn texts(value: &Value, key: &str) -> Vec<String> {
    let Some(items) = value.get(key).and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .map(|item| match item.as_str() {
            Some(text) => text.to_owned(),
            None => item.to_string(),
        })
        .collect()
}

fn step(todo: &Value) -> TodoItem {
    let status = text(todo, FIELD_STATUS);
    let state = if STEP_DONE.contains(&status) {
        TodoState::Done
    } else if STEP_ACTIVE.contains(&status) {
        TodoState::Active
    } else {
        TodoState::Pending
    };
    TodoItem {
        id: text(todo, FIELD_TODO_ID).to_owned(),
        content: text(todo, "content").to_owned(),
        active_form: String::new(),
        state,
    }
}

impl PlanCard {
    /// 宿主给的方案对象；不是方案（缺 `plan_id` 或 `title`）为 `None`（同前端 `isStoredPlan`）。
    pub fn parse(plan: &Value) -> Option<Self> {
        let id = plan.get(FIELD_ID)?.as_str()?.to_owned();
        let title = plan.get(FIELD_TITLE)?.as_str()?.to_owned();
        let questions = texts(plan, FIELD_QUESTIONS);
        let steps = plan
            .get(FIELD_TODOS)
            .and_then(Value::as_array)
            .map(|todos| todos.iter().map(step).collect())
            .unwrap_or_default();
        Some(Self {
            id,
            title,
            summary: text(plan, FIELD_SUMMARY).to_owned(),
            steps,
            assumptions: texts(plan, FIELD_ASSUMPTIONS),
            answers: vec![String::new(); questions.len()],
            questions,
            status: PlanStatus::from_wire(text(plan, FIELD_STATUS)),
            harness: plan.get(FIELD_HARNESS).is_some_and(|v| !v.is_null()),
            raw: plan.clone(),
        })
    }

    /// 新方案替代的旧方案 id（指向自己不算）。
    pub fn supersedes(&self) -> Option<&str> {
        Some(text(&self.raw, FIELD_SUPERSEDES)).filter(|old| !old.is_empty() && *old != self.id)
    }

    /// 同一方案的新版本换进来：题面没变的答案留着。
    pub fn keep_answers_from(&mut self, old: &PlanCard) {
        for (question, answer) in self.questions.iter().zip(self.answers.iter_mut()) {
            if let Some(i) = old.questions.iter().position(|q| q == question) {
                answer.clone_from(&old.answers[i]);
            }
        }
    }

    /// 显示用的状态：没有 harness 的 `executing` 按 `handed_off`。
    pub fn effective(&self) -> PlanStatus {
        match self.status {
            PlanStatus::Executing if !self.harness => PlanStatus::HandedOff,
            other => other,
        }
    }

    pub fn executable(&self) -> bool {
        self.effective() == PlanStatus::Awaiting
    }

    /// 第一道还没答的题。
    pub fn unanswered(&self) -> Option<usize> {
        self.answers.iter().position(|a| a.trim().is_empty())
    }

    pub fn answered_count(&self) -> usize {
        self.answers.iter().filter(|a| !a.trim().is_empty()).count()
    }

    /// 能不能「确认执行」：还在待确认，且每道待定问题都答了。
    pub fn can_execute(&self) -> bool {
        self.executable() && self.unanswered().is_none()
    }

    fn all_steps_done(&self) -> bool {
        !self.steps.is_empty() && self.steps.iter().all(|s| s.state == TodoState::Done)
    }

    /// 状态标签的语言键（判定顺序同 `PlanCard.tsx`）。
    pub fn status_key(&self) -> &'static str {
        let status = self.effective();
        let executing = status == PlanStatus::Executing && !self.all_steps_done();
        if executing {
            return "chat:plan.status.executing";
        }
        match status {
            PlanStatus::Completed => "chat:plan.status.completed",
            _ if self.all_steps_done() => "chat:plan.status.completed",
            PlanStatus::HandedOff => "chat:plan.status.handedOff",
            PlanStatus::Superseded => "chat:plan.status.superseded",
            PlanStatus::Abandoned => "chat:plan.status.abandoned",
            _ if self.unanswered().is_some() => "chat:plan.status.pendingInfo",
            _ => "chat:plan.status.pendingConfirm",
        }
    }

    pub fn set_status(&mut self, next: PlanStatus) {
        self.status = next;
        if let Some(map) = self.raw.as_object_mut() {
            map.insert(FIELD_STATUS.to_owned(), Value::from(next.wire()));
        }
    }

    /// 卡上答案：题面 → 去掉首尾空白的答案，只收答了的（同 `PlanCard.tsx::buildAnsweredMap`）。
    pub fn answered_map(&self) -> Map<String, Value> {
        self.questions
            .iter()
            .zip(&self.answers)
            .filter(|(_, answer)| !answer.trim().is_empty())
            .map(|(question, answer)| (question.clone(), Value::from(answer.trim())))
            .collect()
    }

    /// 执行轮发给模型的正文：原始需求，空时用 [`EXECUTE_FALLBACK_REQUEST`]。
    pub fn execute_request(&self) -> String {
        match text(&self.raw, FIELD_REQUEST) {
            "" => EXECUTE_FALLBACK_REQUEST.to_owned(),
            request => request.to_owned(),
        }
    }

    /// 执行轮的 `plan_context`：方案原样，卡上有答案时 `answered_questions` 换成这些答案。
    pub fn execute_context(&self) -> Value {
        let mut context = self.raw.clone();
        let answers = self.answered_map();
        if !answers.is_empty() {
            context[FIELD_ANSWERED] = Value::Object(answers);
        }
        context
    }

    /// 修改轮的 `plan_context`：旧方案，已答问题并上卡上答案（卡上的优先），标明修改意图。
    pub fn revise_context(&self) -> Value {
        let mut answered = self
            .raw
            .get(FIELD_ANSWERED)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        answered.extend(self.answered_map());
        let mut context = self.raw.clone();
        context[FIELD_ANSWERED] = Value::Object(answered);
        context[FIELD_INTENT] = Value::from(INTENT_REVISE);
        context[FIELD_REVISE_OF] = Value::from(self.id.clone());
        context
    }

    /// `todo_delta`：按 todo id 并进步骤，没有就追加（同前端 `applyTodoDelta`）。
    pub fn merge_todo(&mut self, incoming: &Value) {
        let mut todos: Vec<Value> = self
            .raw
            .get(FIELD_TODOS)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let id = incoming.get(FIELD_TODO_ID);
        let mut found = false;
        for todo in todos
            .iter_mut()
            .filter(|todo| todo.get(FIELD_TODO_ID) == id)
        {
            if let (Some(target), Some(source)) = (todo.as_object_mut(), incoming.as_object()) {
                target.extend(source.iter().map(|(k, v)| (k.clone(), v.clone())));
            }
            found = true;
        }
        if !found {
            todos.push(incoming.clone());
        }
        self.steps = todos.iter().map(step).collect();
        if let Some(map) = self.raw.as_object_mut() {
            map.insert(FIELD_TODOS.to_owned(), Value::Array(todos));
        }
    }
}

#[cfg(test)]
mod tests;
