//! `/schedule` 面板的状态和按键：定时任务列表（当前对话 / 全部）——暂停、恢复、取消、删除
//! （先确认）；运行记录（标已读、全部已读、往前翻页）。画面在 [`super::schedule_rows`]。
//!
//! 新建照旧在对话里让 Agent 登记，这里不建；到期投递归宿主的投递环，不经过这块面板。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::form::{Pending, PendingStep};
use super::sync_panel::call;
use super::{items_of, s, step, Action, Load, Request, Slot, Then};
use crate::i18n::{t, tf};
use crate::protocol::sync::{self as m, fields as f};

/// 运行记录一页多少条。
pub const RUNS_LIMIT: u32 = 50;
/// 定时项 / 运行记录里的字段（snake_case，同图形版 DTO）。
pub const STATUS: &str = "status";
pub const TITLE: &str = "title";
pub const UNREAD: &str = "unread";
const UNREAD_TOTAL: &str = "unread_total";
const NEXT_BEFORE: &str = "next_before";
/// 定时项的状态取值。
pub const STATUS_ACTIVE: &str = "active";
pub const STATUS_PAUSED: &str = "paused";
pub const STATUS_CANCELLED: &str = "cancelled";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScheduleView {
    List,
    Runs,
}

pub struct SchedulePanel {
    /// 打开时所在的对话；没有就只能看全部。
    pub thread_id: Option<String>,
    pub all: bool,
    pub view: ScheduleView,
    pub cursor: usize,
    pub items: Vec<Value>,
    pub runs: Vec<Value>,
    pub unread_total: i64,
    /// 还有更早的运行记录时，下一页从这里往前。
    pub next_before: Option<i64>,
    /// 当前这页从哪往前（`None` 是最新一页）。
    pub before: Option<i64>,
    pub error: Option<String>,
    pub confirm: Option<Pending>,
}

impl SchedulePanel {
    pub fn new(thread_id: Option<String>) -> Self {
        Self {
            all: thread_id.is_none(),
            thread_id,
            view: ScheduleView::List,
            cursor: 0,
            items: Vec::new(),
            runs: Vec::new(),
            unread_total: 0,
            next_before: None,
            before: None,
            error: None,
            confirm: None,
        }
    }

    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        match self.view {
            ScheduleView::List => {
                let mut params = json!({ f::INCLUDE_INACTIVE: true });
                if let Some(thread_id) = self.thread_id.as_ref().filter(|_| !self.all) {
                    params[f::THREAD_ID] = Value::from(thread_id.as_str());
                }
                vec![Load {
                    method: m::SCHEDULES_LIST,
                    params,
                    slot: Slot::Schedules,
                }]
            }
            ScheduleView::Runs => {
                let mut params = json!({ f::UNREAD_ONLY: false, f::LIMIT: RUNS_LIMIT });
                if let Some(before) = self.before {
                    params[f::BEFORE] = Value::from(before);
                }
                vec![Load {
                    method: m::SCHEDULES_RUNS,
                    params,
                    slot: Slot::Runs,
                }]
            }
        }
    }

    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        let value = match result {
            Ok(value) => value,
            Err(error) => return self.error = Some(error),
        };
        match slot {
            Slot::Schedules => self.items = items_of(&value),
            Slot::Runs => {
                self.runs = items_of(&value);
                self.unread_total = value[UNREAD_TOTAL].as_i64().unwrap_or(0);
                self.next_before = value[NEXT_BEFORE].as_i64();
            }
            _ => {}
        }
        self.cursor = self.cursor.min(self.len().saturating_sub(1));
    }

    fn len(&self) -> usize {
        match self.view {
            ScheduleView::List => self.items.len(),
            ScheduleView::Runs => self.runs.len(),
        }
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if self.confirm.is_some() {
            match Pending::key(code) {
                PendingStep::Confirm => {
                    return self
                        .confirm
                        .take()
                        .map_or(Action::Stay, |p| Action::Call(p.request))
                }
                PendingStep::Cancel => self.confirm = None,
                PendingStep::Stay => {}
            }
            return Action::Stay;
        }
        if matches!(code, KeyCode::Up | KeyCode::Down) {
            self.cursor = step(self.cursor, self.len(), code);
            return Action::Stay;
        }
        match self.view {
            ScheduleView::List => self.list_key(code),
            ScheduleView::Runs => self.runs_key(code),
        }
    }

    fn list_key(&mut self, code: KeyCode) -> Action {
        match code {
            KeyCode::Esc | KeyCode::Char('q') => return Action::Close,
            KeyCode::F(5) => return Action::Reload,
            KeyCode::Tab if self.thread_id.is_some() => {
                self.all = !self.all;
                self.cursor = 0;
                return Action::Reload;
            }
            KeyCode::Char('l') => return self.show(ScheduleView::Runs),
            _ => {}
        }
        let Some(item) = self.items.get(self.cursor) else {
            return Action::Stay;
        };
        let id = s(item, f::ID).to_owned();
        let status = s(item, STATUS);
        match code {
            KeyCode::Char(' ' | 'p') if status != STATUS_CANCELLED => {
                let paused = status == STATUS_ACTIVE;
                let done = if paused {
                    "tui:schedule.pausedDone"
                } else {
                    "tui:schedule.resumedDone"
                };
                call(
                    m::SCHEDULES_SET_PAUSED,
                    json!({ f::ID: id, f::PAUSED: paused }),
                    done,
                )
            }
            KeyCode::Char('c') if status != STATUS_CANCELLED => call(
                m::SCHEDULES_CANCEL,
                json!({ f::ID: id }),
                "tui:schedule.cancelledDone",
            ),
            KeyCode::Char('d') | KeyCode::Delete => {
                let title = match s(item, TITLE) {
                    "" => t("tui:schedule.untitled"),
                    title => title.to_owned(),
                };
                self.confirm = Some(Pending {
                    text: tf("tui:schedule.confirmDelete", &[("title", &title)]),
                    request: Request {
                        method: m::SCHEDULES_DELETE,
                        params: json!({ f::ID: id, f::CONFIRM: true }),
                        done: "tui:schedule.deletedDone",
                        then: Then::Reload,
                    },
                });
                Action::Stay
            }
            _ => Action::Stay,
        }
    }

    fn runs_key(&mut self, code: KeyCode) -> Action {
        match code {
            KeyCode::Char('q') => Action::Close,
            KeyCode::Esc | KeyCode::Char('l') => self.show(ScheduleView::List),
            KeyCode::F(5) => {
                self.before = None;
                Action::Reload
            }
            KeyCode::Char('n') => match self.next_before {
                Some(before) => {
                    self.before = Some(before);
                    self.cursor = 0;
                    Action::Reload
                }
                None => Action::Stay,
            },
            KeyCode::Char('a') if self.unread_total > 0 => call(
                m::SCHEDULES_MARK_READ,
                json!({ f::RUN_IDS: [] }),
                "tui:schedule.markedAllRead",
            ),
            KeyCode::Enter | KeyCode::Char('m') => match self.runs.get(self.cursor) {
                Some(run) if run[UNREAD].as_bool() == Some(true) => call(
                    m::SCHEDULES_MARK_READ,
                    json!({ f::RUN_IDS: [s(run, f::ID)] }),
                    "tui:schedule.markedRead",
                ),
                _ => Action::Stay,
            },
            _ => Action::Stay,
        }
    }

    fn show(&mut self, view: ScheduleView) -> Action {
        self.view = view;
        self.cursor = 0;
        self.before = None;
        Action::Reload
    }
}
