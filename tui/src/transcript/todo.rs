//! 待办：`todo_update` 帧改进对话流，以及运行中停靠在输入框上方的那一行（只算数据，不碰终端）。
//!
//! 停靠规则和图形版不同（用户要的）：图形版取整条对话最后一份待办、只要有没完成的就一直停靠
//! （`ChatMessageList.logic.ts::findDockedTodoPart`，跨轮次）；终端只在**轮次进行中**停靠这一轮的
//! 待办，停靠期间对话流里的待办块不重复画，轮次一结束就收回到对话流。

use serde_json::Value;

use super::{field, Block, Transcript};
use crate::i18n::{t, tf};
use crate::text::{truncate, width};

/// 当前项最多占多少格：图形版截 42 字（`Chat/constants.ts::TODO_ACTIVE_FORM_COLLAPSED_MAX_LENGTH`），
/// 终端按显示宽度算，42 个全角字即 84 格。
pub const ACTIVE_MAX_CELLS: usize = 84;
/// 没有进行中的项时的标题（复用图形版的键）。
pub const KEY_ALL_DONE: &str = "chat:todo.allDone";
pub const KEY_WAITING_NEXT: &str = "chat:todo.waitingNext";
/// 停靠行的计数：`待办 2/5`。
const KEY_COUNT: &str = "tui:todo.count";
/// 状态线上值（sidecar `todo_tool._VALID_STATUSES`）。
const STATUS_COMPLETED: &str = "completed";
const STATUS_IN_PROGRESS: &str = "in_progress";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TodoState {
    Done,
    Active,
    Pending,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TodoItem {
    /// sidecar 给的稳定 id（`todo-1`…）；老帧没有时为空。
    pub id: String,
    pub content: String,
    /// 进行中时显示的那句（`activeForm`）；没有时为空。
    pub active_form: String,
    pub state: TodoState,
}

impl TodoItem {
    /// 一项 `todos[]`；没有正文的丢掉（同 sidecar `normalize_todos`）。
    pub fn parse(item: &Value) -> Option<Self> {
        let content = field(item, "content").trim();
        if content.is_empty() {
            return None;
        }
        let state = match field(item, "status") {
            STATUS_COMPLETED => TodoState::Done,
            STATUS_IN_PROGRESS => TodoState::Active,
            _ => TodoState::Pending,
        };
        let active_form = ["activeForm", "active_form"]
            .iter()
            .map(|k| field(item, k).trim())
            .find(|s| !s.is_empty())
            .unwrap_or_default();
        Some(Self {
            id: field(item, "id").to_owned(),
            content: content.to_owned(),
            active_form: active_form.to_owned(),
            state,
        })
    }

    /// 进行中显示的那句：`activeForm`，没有就用 `content`。
    pub fn doing(&self) -> &str {
        if self.active_form.is_empty() {
            &self.content
        } else {
            &self.active_form
        }
    }
}

pub fn done_count(items: &[TodoItem]) -> usize {
    items.iter().filter(|t| t.state == TodoState::Done).count()
}

/// 当前项：第一个进行中的（同图形版 `TodoProgressBar`）。
pub fn current(items: &[TodoItem]) -> Option<&TodoItem> {
    items.iter().find(|t| t.state == TodoState::Active)
}

/// 停靠行的后半句：当前项（截到 [`ACTIVE_MAX_CELLS`] 格），没有进行中的项时说全部完成或等下一项。
pub fn headline(items: &[TodoItem]) -> String {
    match current(items) {
        Some(item) => truncate(item.doing(), ACTIVE_MAX_CELLS),
        None if done_count(items) == items.len() => t(KEY_ALL_DONE),
        None => t(KEY_WAITING_NEXT),
    }
}

/// 计数：`待办 2/5`。
pub fn count_label(items: &[TodoItem]) -> String {
    let done = done_count(items).to_string();
    let total = items.len().to_string();
    tf(KEY_COUNT, &[("done", &done), ("total", &total)])
}

/// 停靠行的两段：计数与当前项；当前项按剩下的 `room` 格再截（放不下时只截它）。
pub fn dock_parts(items: &[TodoItem], room: usize) -> (String, String) {
    let count = count_label(items);
    let left = room.saturating_sub(width(&count));
    (count, truncate(&headline(items), left))
}

/// 有没有没完成的项（全部完成就不停靠，同图形版）。
pub fn unfinished(items: &[TodoItem]) -> bool {
    items.iter().any(|t| t.state != TodoState::Done)
}

impl Transcript {
    pub(super) fn todos(&mut self, frame: &Value) {
        let Some(items) = frame.get("todos").and_then(Value::as_array) else {
            return;
        };
        let items: Vec<TodoItem> = items.iter().filter_map(TodoItem::parse).collect();
        // 同一轮里原地刷新，不重复打印。
        let start = self.turn_start.min(self.blocks.len());
        if let Some(Block::Todo(old)) = self.blocks[start..]
            .iter_mut()
            .rev()
            .find(|b| matches!(b, Block::Todo(_)))
        {
            *old = items;
            return;
        }
        self.close_thinking();
        self.push(Block::Todo(items));
    }

    /// 停靠中的待办块在第几块：轮次进行中、这一轮最近的待办块还有没完成的项。
    /// 轮次结束（`running == false`）就是 `None`，待办块回到对话流照常画。
    pub fn docked_todo(&self, running: bool) -> Option<usize> {
        if !running {
            return None;
        }
        let start = self.turn_start.min(self.blocks.len());
        let (i, block) = self
            .blocks
            .iter()
            .enumerate()
            .skip(start)
            .rev()
            .find(|(_, b)| matches!(b, Block::Todo(_)))?;
        match block {
            Block::Todo(items) if unfinished(items) => Some(i),
            _ => None,
        }
    }

    /// 停靠中的待办项（没有停靠为 `None`）。
    pub fn docked_items(&self, running: bool) -> Option<&[TodoItem]> {
        match self.blocks.get(self.docked_todo(running)?) {
            Some(Block::Todo(items)) => Some(items),
            _ => None,
        }
    }
}

/// `Ctrl+O` 这一下给谁：审批卡 > 停靠的待办条 > 最近的工具组。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExpandTarget {
    Card,
    Todo,
    ToolGroup,
}

/// 优先级链：有展开着的审批卡时展开审批卡；否则轮次进行中且待办条停靠着时展开 / 收起待办列表；
/// 否则展开最近的工具组。
pub fn expand_target(card_open: bool, todo_docked: bool) -> ExpandTarget {
    if card_open {
        ExpandTarget::Card
    } else if todo_docked {
        ExpandTarget::Todo
    } else {
        ExpandTarget::ToolGroup
    }
}

#[cfg(test)]
#[path = "todo_tests.rs"]
mod tests;
