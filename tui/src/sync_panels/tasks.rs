//! `/tasks` 任务中心面板的状态和按键：任务列表 → 回车看一个任务的运行记录 → 回车 / l 看一次运行的
//! 节点与日志；列表和运行记录里 r 用宿主任务引擎立即运行、c 取消宿主正在跑的那次。画面在
//! [`super::task_rows`]。
//!
//! 宿主推的 `task.*` 事件这里不收：运行、取消之后重拉，进度靠 F5。图形版开着窗口时宿主把 `task.run`
//! 转交窗口（应答带 `delegated: "window"`，提示换成「已交给图形版窗口运行」）；窗口没接到才回错，
//! 说明照常提示出来。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::sync_panel::call;
use super::{s, step, Action, Load, Slot};
use crate::i18n::t;
use crate::protocol::tasks::{self as m, delegated, fields as f, record as r};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TasksView {
    List,
    Runs,
    Logs,
}

pub struct TasksPanel {
    pub view: TasksView,
    pub cursor: usize,
    /// 回到列表时光标放回哪个任务。
    pub list_cursor: usize,
    pub tasks: Vec<Value>,
    pub runs: Vec<Value>,
    /// 宿主任务引擎在本进程里正在跑的运行（`{run_id, task_id, trigger, started_at}`）。
    pub active: Vec<Value>,
    /// 正在看的那次运行的完整记录。
    pub run: Option<Value>,
    /// 正在看的任务（id、名字）。
    pub task: Option<(String, String)>,
    pub run_id: Option<String>,
    pub error: Option<String>,
}

/// 数组字段，形状不对当空。
fn array_of(value: &Value, key: &str) -> Vec<Value> {
    value[key].as_array().cloned().unwrap_or_default()
}

impl TasksPanel {
    pub fn new() -> Self {
        Self {
            view: TasksView::List,
            cursor: 0,
            list_cursor: 0,
            tasks: Vec::new(),
            runs: Vec::new(),
            active: Vec::new(),
            run: None,
            task: None,
            run_id: None,
            error: None,
        }
    }

    /// 正在看的任务；还在列表里时空串。
    pub fn task_id(&self) -> &str {
        self.task.as_ref().map_or("", |(id, _)| id.as_str())
    }

    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        let (method, params, slot) = match self.view {
            TasksView::List => (m::TASK_LIST, json!({}), Slot::Tasks),
            TasksView::Runs => (
                m::TASK_RUNS,
                json!({ f::TASK_ID: self.task_id() }),
                Slot::TaskRuns,
            ),
            TasksView::Logs => (
                m::TASK_RUN_DETAIL,
                json!({
                    f::TASK_ID: self.task_id(),
                    f::RUN_ID: self.run_id.as_deref().unwrap_or_default(),
                }),
                Slot::TaskRun,
            ),
        };
        vec![Load {
            method,
            params,
            slot,
        }]
    }

    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        let value = match result {
            Ok(value) => value,
            Err(error) => return self.error = Some(error),
        };
        match slot {
            Slot::Tasks => {
                self.tasks = array_of(&value, f::TASKS);
                self.active = array_of(&value, f::ACTIVE);
            }
            Slot::TaskRuns => {
                self.runs = array_of(&value, f::RUNS);
                self.active = array_of(&value, f::ACTIVE);
            }
            Slot::TaskRun => self.run = value.get(f::RUN).filter(|run| run.is_object()).cloned(),
            _ => {}
        }
        self.cursor = self.cursor.min(self.len().saturating_sub(1));
    }

    fn len(&self) -> usize {
        match self.view {
            TasksView::List => self.tasks.len(),
            TasksView::Runs => self.runs.len(),
            TasksView::Logs => self.run.as_ref().map_or(0, super::task_rows::detail_len),
        }
    }

    /// 写操作成功了：`task.run` 被转交图形版窗口时换掉「已开始运行」。
    pub fn accept(&self, result: &Value) -> Option<String> {
        (s(result, f::DELEGATED) == delegated::WINDOW).then(|| t("tui:tasks.runDelegated"))
    }

    /// 这个任务在宿主任务引擎里正在跑的那次。
    pub fn active_run(&self, task_id: &str) -> Option<&str> {
        self.active
            .iter()
            .find(|run| s(run, f::TASK_ID) == task_id)
            .map(|run| s(run, f::RUN_ID))
            .filter(|run_id| !run_id.is_empty())
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if matches!(code, KeyCode::Up | KeyCode::Down) {
            self.cursor = step(self.cursor, self.len(), code);
            return Action::Stay;
        }
        match code {
            KeyCode::Char('q') => return Action::Close,
            KeyCode::F(5) => return Action::Reload,
            _ => {}
        }
        match self.view {
            TasksView::List => self.list_key(code),
            TasksView::Runs => self.runs_key(code),
            TasksView::Logs => match code {
                KeyCode::Esc | KeyCode::Char('l') => self.show(TasksView::Runs),
                _ => Action::Stay,
            },
        }
    }

    fn list_key(&mut self, code: KeyCode) -> Action {
        if code == KeyCode::Esc {
            return Action::Close;
        }
        let Some(item) = self.tasks.get(self.cursor) else {
            return Action::Stay;
        };
        let id = s(item, r::ID).to_owned();
        match code {
            KeyCode::Enter => {
                self.task = Some((id, s(item, r::NAME).to_owned()));
                self.list_cursor = self.cursor;
                self.show(TasksView::Runs)
            }
            _ => self.run_or_cancel(&id, code),
        }
    }

    fn runs_key(&mut self, code: KeyCode) -> Action {
        match code {
            KeyCode::Esc => {
                let action = self.show(TasksView::List);
                self.cursor = self.list_cursor;
                action
            }
            KeyCode::Enter | KeyCode::Char('l') => match self.runs.get(self.cursor) {
                Some(run) => {
                    self.run_id = Some(s(run, r::RUN_ID).to_owned());
                    self.run = None;
                    self.show(TasksView::Logs)
                }
                None => Action::Stay,
            },
            _ => {
                let id = self.task_id().to_owned();
                self.run_or_cancel(&id, code)
            }
        }
    }

    /// r 立即运行，c 取消正在跑的那次（没有在跑的就不动）。
    fn run_or_cancel(&self, task_id: &str, code: KeyCode) -> Action {
        match code {
            KeyCode::Char('r') if !task_id.is_empty() => call(
                m::TASK_RUN,
                json!({ f::TASK_ID: task_id }),
                "tui:tasks.runStarted",
            ),
            KeyCode::Char('c') => match self.active_run(task_id) {
                Some(run_id) => call(
                    m::TASK_CANCEL,
                    json!({ f::RUN_ID: run_id }),
                    "tui:tasks.cancelled",
                ),
                None => Action::Stay,
            },
            _ => Action::Stay,
        }
    }

    fn show(&mut self, view: TasksView) -> Action {
        self.view = view;
        self.cursor = 0;
        Action::Reload
    }
}
