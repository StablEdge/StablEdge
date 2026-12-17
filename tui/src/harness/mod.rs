//! Complex（harness）方案进度：把流里的 `harness_plan`、`harness_checkpoint`、`executor_todo_update`、
//! `todo_status`、`harness_summary` 投影成输入框上方的一行停靠条（只算数据，不碰终端）。
//!
//! 口径同图形版 `streamHandlers/streamHarness.ts`：定稿时首步记为进行中（sidecar 派发帧后才置
//! `in_progress`）；检查点只认同一 `plan_id`；步骤状态的线上值见 [`wire`]。中断后的「继续 / 放弃」卡
//! 在 [`resume`]。

pub mod resume;

use std::collections::HashMap;

use serde_json::Value;

use crate::protocol::frames;
use crate::transcript::{TodoItem, TodoState};

pub use resume::{CardAction, ResumeCard};

/// sidecar 的步骤状态与生命周期（真源 `python/app/agent/constants.py`）。
pub mod wire {
    pub const IN_PROGRESS: &str = "in_progress";
    pub const AWAITING_REVIEW: &str = "awaiting_review";
    pub const REVISION_REQUIRED: &str = "revision_required";
    pub const COMPLETED: &str = "completed";
    pub const COMPLETED_UNVERIFIED: &str = "completed_unverified";
    pub const FORCED_PASS: &str = "forced_pass";
    pub const LIFECYCLE_ACTIVE: &str = "active";
}

/// 停靠条上步骤状态的标签（复用图形版的键）。
const TAG_EXECUTING: &str = "chat:plan.status.executing";
const TAG_REVIEWING: &str = "chat:plan.todo.reviewing";
const TAG_REWORK: &str = "chat:plan.todo.revisionRequired";
const TAG_UNVERIFIED: &str = "chat:plan.todo.completedUnverified";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StepStatus {
    #[default]
    Pending,
    Running,
    Reviewing,
    Rework,
    Done,
    DoneUnverified,
}

impl StepStatus {
    /// 线上值；认不出的按待做（同 `resolveTodoPatch` 不改状态的口径，这里取保守值）。
    pub fn from_wire(status: &str) -> Self {
        match status {
            wire::IN_PROGRESS => Self::Running,
            wire::AWAITING_REVIEW => Self::Reviewing,
            wire::REVISION_REQUIRED => Self::Rework,
            wire::COMPLETED => Self::Done,
            wire::COMPLETED_UNVERIFIED | wire::FORCED_PASS => Self::DoneUnverified,
            _ => Self::Pending,
        }
    }

    pub fn is_done(self) -> bool {
        matches!(self, Self::Done | Self::DoneUnverified)
    }

    /// 正在这一步上（执行、复核或整改中）。
    pub fn is_current(self) -> bool {
        matches!(self, Self::Running | Self::Reviewing | Self::Rework)
    }

    /// 停靠条右侧的标签键；待做和已完成不挂标签。
    pub fn tag_key(self) -> Option<&'static str> {
        match self {
            Self::Running => Some(TAG_EXECUTING),
            Self::Reviewing => Some(TAG_REVIEWING),
            Self::Rework => Some(TAG_REWORK),
            Self::DoneUnverified => Some(TAG_UNVERIFIED),
            Self::Pending | Self::Done => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    pub id: String,
    pub content: String,
    pub status: StepStatus,
}

/// 一份方案的进度（只来自本连接看到的流帧，或 `harness.active` 的结果）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct HarnessProgress {
    pub harness_id: String,
    pub title: String,
    pub revision: u64,
    pub steps: Vec<Step>,
    /// 步骤 id → 它的执行子任务。
    pub sub_steps: HashMap<String, Vec<TodoItem>>,
    pub lifecycle: String,
    /// 收尾总结已开始：方案走完，停靠条收起。
    pub summarized: bool,
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn todo_items(v: Option<&Value>) -> Vec<TodoItem> {
    v.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(TodoItem::parse)
        .collect()
}

fn step_of(v: &Value) -> Option<Step> {
    let content = text(v, "content").trim();
    (!content.is_empty()).then(|| Step {
        id: text(v, "id").to_owned(),
        content: content.to_owned(),
        status: StepStatus::from_wire(text(v, "status")),
    })
}

impl HarnessProgress {
    /// `harness.active` 的 `harness`（`null` 为 `None`）。
    pub fn from_active(harness: &Value) -> Option<Self> {
        let id = text(harness, "harness_id");
        if id.is_empty() {
            return None;
        }
        let mut progress = Self {
            harness_id: id.to_owned(),
            title: text(harness, "title").to_owned(),
            revision: harness.get("revision").and_then(Value::as_u64).unwrap_or(0),
            lifecycle: text(harness, "lifecycle").to_owned(),
            ..Self::default()
        };
        if let Some(steps) = harness.get("steps").and_then(Value::as_array) {
            progress.steps = steps.iter().filter_map(step_of).collect();
        }
        let current = text(harness, "current_step_id");
        let subs = todo_items(harness.get("sub_steps"));
        if !current.is_empty() && !subs.is_empty() {
            progress.sub_steps.insert(current.to_owned(), subs);
        }
        Some(progress)
    }

    /// 停靠条还该不该在：有步骤、生命周期还是 active、没进收尾。
    pub fn active(&self) -> bool {
        !self.steps.is_empty()
            && !self.summarized
            && (self.lifecycle.is_empty() || self.lifecycle == wire::LIFECYCLE_ACTIVE)
    }

    pub fn done_count(&self) -> usize {
        self.steps.iter().filter(|s| s.status.is_done()).count()
    }

    /// 当前步骤：第一个执行 / 复核 / 整改中的，没有就第一个待做的。
    pub fn current_step(&self) -> Option<(usize, &Step)> {
        let steps = self.steps.iter().enumerate();
        steps
            .clone()
            .find(|(_, s)| s.status.is_current())
            .or_else(|| steps.clone().find(|(_, s)| s.status == StepStatus::Pending))
    }

    /// 当前步骤里正在做的子任务。
    pub fn current_sub(&self) -> Option<&TodoItem> {
        let (_, step) = self.current_step()?;
        self.sub_steps
            .get(&step.id)?
            .iter()
            .find(|t| t.state == TodoState::Active)
    }

    fn owns(&self, frame: &Value) -> bool {
        let id = text(frame, "plan_id");
        id.is_empty() || self.harness_id.is_empty() || id == self.harness_id
    }

    fn checkpoint(&mut self, frame: &Value) {
        if let Some(revision) = frame.get("revision").and_then(Value::as_u64) {
            self.revision = revision;
        }
        let lifecycle = text(frame, "lifecycle");
        if !lifecycle.is_empty() {
            self.lifecycle = lifecycle.to_owned();
        }
        let current = text(frame, "current_todo_id");
        if current.is_empty() {
            return;
        }
        let status = text(frame, "current_todo_status");
        if let Some(step) = self.steps.iter_mut().find(|s| s.id == current) {
            if !status.is_empty() {
                step.status = StepStatus::from_wire(status);
            }
        }
        if frame.get("current_execution_todos").is_some() {
            let subs = todo_items(frame.get("current_execution_todos"));
            self.sub_steps.insert(current.to_owned(), subs);
        }
    }

    fn todo_status(&mut self, frame: &Value) {
        let status = text(frame, "status");
        if status.is_empty() {
            return;
        }
        let id = text(frame, "todo_id");
        let index = frame.get("index").and_then(Value::as_u64);
        let found = match id {
            "" => index.and_then(|i| self.steps.get_mut(usize::try_from(i).ok()?)),
            id => self.steps.iter_mut().find(|s| s.id == id),
        };
        if let Some(step) = found {
            step.status = StepStatus::from_wire(status);
        }
    }

    /// 吃一帧；不是方案帧（或不是这份方案的）返回 false。
    pub fn apply(&mut self, frame: &Value) -> bool {
        let kind = text(frame, "type");
        if kind == frames::HARNESS_PLAN {
            return self.plan(frame);
        }
        if !self.owns(frame) {
            return false;
        }
        match kind {
            frames::HARNESS_CHECKPOINT => self.checkpoint(frame),
            frames::EXECUTOR_TODO_UPDATE => {
                let parent = text(frame, "parent_todo_id");
                if parent.is_empty() || frame.get("todos").is_none() {
                    return false;
                }
                let subs = todo_items(frame.get("todos"));
                self.sub_steps.insert(parent.to_owned(), subs);
            }
            frames::TODO_STATUS => self.todo_status(frame),
            frames::HARNESS_SUMMARY => self.summarized = true,
            _ => return false,
        }
        true
    }

    /// 定稿：整份换掉，首步记为进行中。
    fn plan(&mut self, frame: &Value) -> bool {
        let Some(plan) = frame.get("plan") else {
            return false;
        };
        let mut steps: Vec<Step> = plan
            .get("todos")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(step_of)
            .collect();
        if let Some(first) = steps.first_mut() {
            first.status = StepStatus::Running;
        }
        *self = Self {
            harness_id: text(plan, "plan_id").to_owned(),
            title: text(plan, "title").to_owned(),
            revision: frame.get("revision").and_then(Value::as_u64).unwrap_or(0),
            steps,
            lifecycle: wire::LIFECYCLE_ACTIVE.to_owned(),
            ..Self::default()
        };
        true
    }
}

/// 应用里的 Complex 状态：本连接看到的进度、中断后的「继续 / 放弃」卡。
#[derive(Debug, Default)]
pub struct HarnessState {
    pub progress: Option<HarnessProgress>,
    pub card: Option<ResumeCard>,
    /// 这一轮的续跑被拒：修订号过期（流里见到了，轮末提示并刷新）。
    pub stale_resume: bool,
}

impl HarnessState {
    /// `harness.active` 拉回来的结果：卡片以宿主为准；进度没有或不是同一份时用它垫底
    /// （续跑那一轮 sidecar 不再发定稿帧，停靠条靠它有步骤可画）。
    pub fn on_active(&mut self, result: &Value) {
        self.card = ResumeCard::from_active(result);
        let fresh = result
            .get("harness")
            .and_then(HarnessProgress::from_active)
            .filter(HarnessProgress::active);
        let same = matches!(
            (&fresh, &self.progress),
            (Some(new), Some(old)) if new.harness_id == old.harness_id
        );
        if !same {
            self.progress = fresh;
            return;
        }
        if let (Some(new), Some(old)) = (fresh, self.progress.as_mut()) {
            old.revision = old.revision.max(new.revision);
        }
    }

    /// 吃一帧流；方案帧返回 true。还没有进度时只有定稿帧能建出来。
    pub fn on_frame(&mut self, frame: &Value) -> bool {
        if resume::is_stale_frame(frame) {
            self.stale_resume = true;
        }
        match self.progress.as_mut() {
            Some(progress) => progress.apply(frame),
            None => {
                let mut progress = HarnessProgress::default();
                let taken = text(frame, "type") == frames::HARNESS_PLAN && progress.apply(frame);
                if taken {
                    self.progress = Some(progress);
                }
                taken
            }
        }
    }

    /// 停靠条要不要画：轮次进行中、方案还在走。
    pub fn docked(&self, running: bool) -> Option<&HarnessProgress> {
        self.progress.as_ref().filter(|p| running && p.active())
    }

    /// 换对话 / 新对话：全部清掉。
    pub fn clear(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
