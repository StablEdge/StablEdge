//! `/issues` 的列表：Tab 在「未结束 / 全部」之间换，顶上一行是外部操作审计的待上传数（有才显示）。
//! Enter 看详情，N 新建一条本人的待办（标题、说明两步；派给 Agent / 同事走对话里的派发卡）。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::detail::Detail;
use super::edit::Edit;
use super::prompt::{prompt_footer, prompt_hints, prompt_key, Prompt, Step};
use super::{banner, list_hints, SEP};
use crate::i18n::{t, tf};
use crate::protocol::issues::{self as m, detail as d, fields as f, issue as i, status as st};
use crate::sync_panels::form::{item_row, Form};
use crate::sync_panels::{items_of, label_or_raw, s, step, Action, Load, Row, Slot, View};
use crate::theme::{Glyphs, Tone};

/// 任务状态的语言键前缀（`tui:issues.status.<status>`；没有的照原样显示）。
pub const STATUS_PREFIX: &str = "tui:issues.status.";

pub struct IssuesPanel {
    /// 只列未结束的。
    pub open_only: bool,
    pub items: Vec<Value>,
    pub cursor: usize,
    /// 审计待上传数（`{audit, context, ..}`）；拉不到就不显示。
    pub audit: Option<Value>,
    pub detail: Option<Detail>,
    /// 宿主有同事任务的操作（`collab.inbox`）：详情里才给「同事任务」。
    pub collab: bool,
    pub prompt: Option<Prompt<Edit>>,
    /// 同事任务的操作菜单（开着时数字键选）。
    pub menu: Option<Vec<&'static str>>,
    pub error: Option<String>,
}

impl IssuesPanel {
    pub fn new(collab: bool) -> Self {
        Self {
            open_only: true,
            items: Vec::new(),
            cursor: 0,
            audit: None,
            detail: None,
            collab,
            prompt: None,
            menu: None,
            error: None,
        }
    }

    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        if let Some(detail) = &self.detail {
            return detail.loads();
        }
        vec![
            Load {
                method: m::ISSUES_LIST,
                params: json!({ f::OPEN_ONLY: self.open_only }),
                slot: Slot::Part(m::ISSUES_LIST),
            },
            Load {
                method: m::ISSUES_EXT_AUDIT_PENDING_COUNT,
                params: json!({}),
                slot: Slot::Part(m::ISSUES_EXT_AUDIT_PENDING_COUNT),
            },
        ]
    }

    /// 列表、详情本身拉不到写在顶上；附带的几块（审计数、回写、执行权限、进度、派出记录）拉不到就不显示。
    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        let Slot::Part(method) = slot else {
            return;
        };
        let primary = matches!(method, m::ISSUES_LIST | m::ISSUES_GET);
        let value = match result {
            Ok(value) => Some(value),
            Err(error) if primary => return self.error = Some(error),
            Err(_) => None,
        };
        match method {
            m::ISSUES_LIST => {
                self.items = value.as_ref().map(items_of).unwrap_or_default();
                self.cursor = self.cursor.min(self.items.len().saturating_sub(1));
            }
            m::ISSUES_EXT_AUDIT_PENDING_COUNT => self.audit = value,
            _ => {
                if let Some(detail) = self.detail.as_mut() {
                    detail.fill(method, value);
                }
            }
        }
    }

    /// `issues_changed` 要不要重拉：没在输入、确认、选菜单；看详情时只认这一条（或整体重拉）。
    pub fn wants(&self, data: &Value) -> bool {
        if self.prompt.is_some() || self.menu.is_some() {
            return false;
        }
        match (&self.detail, data[f::ISSUE_ID].as_str()) {
            (Some(detail), Some(id)) => detail.id == id,
            _ => true,
        }
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        match prompt_key(&mut self.prompt, code) {
            Step::Handled(action) => return action,
            Step::Submit(values, edit) => return self.submit(values, edit),
            Step::Idle => {}
        }
        if let Some(menu) = self.menu.take() {
            return self.menu_key(menu, code);
        }
        if self.detail.is_some() {
            return self.detail_key(code);
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => Action::Close,
            KeyCode::F(5) => Action::Reload,
            KeyCode::Tab | KeyCode::BackTab => {
                self.open_only = !self.open_only;
                self.cursor = 0;
                Action::Reload
            }
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.items.len(), code);
                Action::Stay
            }
            KeyCode::Enter | KeyCode::Right => match self.items.get(self.cursor) {
                Some(item) => {
                    self.detail = Some(Detail::new(s(item, i::ID)));
                    Action::Reload
                }
                None => Action::Stay,
            },
            KeyCode::Char('n') => {
                let labels = vec![t("tui:issues.form.title"), t("tui:issues.form.description")];
                self.prompt = Some(Prompt::Form(Form::new(labels, false), Edit::Create));
                Action::Stay
            }
            _ => Action::Stay,
        }
    }

    pub fn view(&self, g: &Glyphs) -> View {
        if let Some(detail) = &self.detail {
            return self.detail_view(detail, g);
        }
        let rows: Vec<Row> = self.items.iter().map(issue_row).collect();
        let cursor = item_row(&rows, self.cursor);
        let tabs = [
            (true, "tui:issues.filter.open"),
            (false, "tui:issues.filter.all"),
        ]
        .iter()
        .map(|(open, key)| (t(key), *open == self.open_only))
        .collect();
        View {
            title: t("tui:issues.title"),
            tabs,
            banner: banner(&self.error, self.audit.as_ref().and_then(audit_line)),
            rows,
            cursor,
            empty: t("tui:issues.empty"),
            footer: prompt_footer(&self.prompt).unwrap_or_default(),
            hints: prompt_hints(&self.prompt).unwrap_or_else(|| {
                list_hints(
                    g,
                    &[
                        ("Enter", "tui:issues.hint.open"),
                        ("Tab", "tui:issues.hint.filter"),
                        ("N", "tui:issues.hint.create"),
                    ],
                )
            }),
        }
    }
}

/// 列表一行：标题；右边是状态、更新时间。
fn issue_row(item: &Value) -> Row {
    let status = s(item, i::STATUS);
    let right = [
        label_or_raw(STATUS_PREFIX, status),
        crate::clock::updated(&item[i::UPDATED_AT]),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(SEP);
    Row::item(s(item, i::TITLE), right, status_tone(status))
}

/// 状态的颜色：卡住、投递失败标红，等人处理标黄，在跑标强调色，已结束变暗。
pub fn status_tone(status: &str) -> Tone {
    match status {
        st::DELIVERY_FAILED | st::STUCK => Tone::Danger,
        st::AWAITING_ANSWER | st::AWAITING_REVIEW | st::AWAITING_AGENT_REVIEW => Tone::Warning,
        st::QUEUED | st::RUNNING => Tone::Accent,
        st::ENDED => Tone::Subtle,
        _ => Tone::Strong,
    }
}

/// 审计待上传数那一行：两项都是 0 时不显示。
pub fn audit_line(counts: &Value) -> Option<String> {
    let audit = counts[d::AUDIT].as_i64().unwrap_or(0);
    let context = counts[d::CONTEXT].as_i64().unwrap_or(0);
    if audit == 0 && context == 0 {
        return None;
    }
    let (audit, context) = (audit.to_string(), context.to_string());
    Some(tf(
        "tui:issues.extAuditPending",
        &[("audit", &audit), ("context", &context)],
    ))
}
