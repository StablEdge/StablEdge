//! `/issues` 的详情：一条任务的说明、提问、待办状态，加回写、执行权限、进度、派出记录四块。
//! 能做的操作按当前状态给（[`Detail::ops`]），按键说明只列能做的；宿主照样会再校验一遍。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::edit::Edit;
use super::list::IssuesPanel;
use super::prompt::{ask, confirm, write, Prompt};
use crate::i18n::{t, tf};
use crate::protocol::issues::{self as m, detail as d, fields as f, issue as i, status};
use crate::sync_panels::{items_of, s, step, Action, Load, Slot};

/// 看着的那条任务和附带的几块。
pub struct Detail {
    pub id: String,
    /// `IssueDetail`（`{issue, links, history, mandate, todo?}`）。
    pub data: Option<Value>,
    pub writeback: Option<Value>,
    pub exec_cap: Option<Value>,
    pub progress: Option<Value>,
    pub records: Vec<Value>,
    pub cursor: usize,
}

/// 详情里的一个操作。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Reply,
    Accept,
    Reject,
    Stop,
    /// 只能驳回越档：批准（补签授权或一次性放行，Q196）只能在图形版点，桥会拒。
    Deny,
    Private,
    Delete,
    Restore,
    WritebackOpen,
    WritebackSend,
    WritebackSkip,
    WritebackRetry,
    CapRelease,
    CapRevoke,
    CapClear,
    Colleague,
}

/// 每个操作的按键和按键说明的语言键；顺序即底边的顺序。
#[rustfmt::skip]
pub const OPS: [(Op, char, &str); 16] = [
    (Op::Reply, 'r', "tui:issues.reply"),
    (Op::Accept, 'y', "tui:issues.accept"),
    (Op::Reject, 'x', "tui:issues.reject"),
    (Op::Stop, 's', "tui:issues.stop"),
    (Op::Deny, 'E', "tui:issues.escalation.deny"),
    (Op::Private, 'p', "tui:issues.private"),
    (Op::Delete, 'd', "tui:issues.delete"),
    (Op::Restore, 'u', "tui:issues.restore"),
    (Op::WritebackOpen, 'o', "tui:issues.writeback.open"),
    (Op::WritebackSend, 'b', "tui:issues.writeback.send"),
    (Op::WritebackSkip, 'k', "tui:issues.writeback.skip"),
    (Op::WritebackRetry, 't', "tui:issues.writeback.retry"),
    (Op::CapRelease, 'a', "tui:issues.execCap.release"),
    (Op::CapRevoke, 'z', "tui:issues.execCap.revoke"),
    (Op::CapClear, 'f', "tui:issues.execCap.clear"),
    (Op::Colleague, 'c', "tui:issues.colleague"),
];

impl Op {
    fn entry(self) -> Option<&'static (Op, char, &'static str)> {
        OPS.iter().find(|(op, ..)| *op == self)
    }

    /// 按键。
    pub fn key(self) -> char {
        self.entry().map(|(_, key, _)| *key).unwrap_or_default()
    }

    /// 按键说明的语言键。
    pub fn hint(self) -> &'static str {
        self.entry().map(|(_, _, hint)| *hint).unwrap_or_default()
    }
}

impl Detail {
    pub fn new(id: &str) -> Self {
        Self {
            id: id.to_owned(),
            data: None,
            writeback: None,
            exec_cap: None,
            progress: None,
            records: Vec::new(),
            cursor: 0,
        }
    }

    pub fn loads(&self) -> Vec<Load> {
        let load = |method: &'static str, params: Value| Load {
            method,
            params,
            slot: Slot::Part(method),
        };
        let by_issue = json!({ f::ISSUE_ID: self.id });
        vec![
            load(m::ISSUES_GET, json!({ f::ID: self.id })),
            load(m::ISSUES_WRITEBACK_GET, by_issue.clone()),
            load(m::ISSUES_EXEC_CAP_GET, by_issue.clone()),
            load(m::ISSUES_PROGRESS, by_issue.clone()),
            load(m::ISSUES_DISPATCH_RECORDS, by_issue),
        ]
    }

    /// 收下一块（`None` 是拉不到：那块不显示）。
    pub fn fill(&mut self, method: &str, value: Option<Value>) {
        match method {
            m::ISSUES_GET => self.data = value,
            m::ISSUES_WRITEBACK_GET => self.writeback = value,
            m::ISSUES_EXEC_CAP_GET => self.exec_cap = value,
            m::ISSUES_PROGRESS => self.progress = value,
            m::ISSUES_DISPATCH_RECORDS => {
                self.records = value.as_ref().map(items_of).unwrap_or_default();
            }
            _ => {}
        }
    }

    pub fn issue(&self) -> &Value {
        self.data
            .as_ref()
            .map_or(&Value::Null, |data| &data[i::ISSUE])
    }

    pub fn todo(&self) -> &Value {
        self.data
            .as_ref()
            .map_or(&Value::Null, |data| &data[i::TODO])
    }

    /// 现在能做的操作（按 [`OPS`] 的顺序）。`collab`：宿主有同事任务的操作。
    pub fn ops(&self, collab: bool) -> Vec<Op> {
        let issue = self.issue();
        if issue.is_null() {
            return Vec::new();
        }
        let todo = self.todo();
        let flag = |value: &Value, key: &str| value[key].as_bool() == Some(true);
        let ended = s(issue, i::STATUS) == status::ENDED;
        let live = !ended && !flag(todo, i::READ_ONLY);
        // 有越档动作待批时状态也是待验收：那时给批准 / 驳回，不给验收。
        let escalation = live && !issue[i::ESCALATION_TIER].is_null();
        let review = live && !escalation && s(issue, i::STATUS) == status::AWAITING_REVIEW;
        let has_todo = todo.is_object() && !flag(todo, i::DELETED);
        let wb = self.writeback.as_ref().unwrap_or(&Value::Null);
        let wb_state = s(wb, d::STATE);
        let wb_open = flag(wb, d::SUPPORTED) && wb[d::EFFECT_ID].is_null();
        let cap = self.exec_cap.as_ref().unwrap_or(&Value::Null);
        let capped = flag(cap, d::APPLICABLE);
        let colleague = collab && !super::colleague_actions(issue).is_empty();
        OPS.iter()
            .map(|(op, ..)| *op)
            .filter(|op| match op {
                Op::Reply | Op::Stop => live,
                Op::Accept | Op::Reject => review,
                Op::Deny => escalation,
                Op::Private => has_todo,
                Op::Delete => has_todo && flag(todo, i::DELETABLE),
                Op::Restore => flag(todo, i::DELETED) && flag(todo, i::RESTORABLE),
                Op::WritebackOpen => wb_open,
                Op::WritebackSend | Op::WritebackSkip => wb_state == d::STATE_DRAFT,
                Op::WritebackRetry => wb_state == d::STATE_FAILED,
                Op::CapRelease => capped && s(cap, d::EFFECTIVE) != d::ALLOW,
                Op::CapRevoke => capped && s(cap, d::EFFECTIVE) != d::DENY,
                Op::CapClear => capped && !cap[d::MANUAL].is_null(),
                Op::Colleague => colleague,
            })
            .collect()
    }
}

impl IssuesPanel {
    /// 详情开着时的按键：Esc / ← 回列表，Q 关面板，其余按 [`Op::key`]。
    pub(super) fn detail_key(&mut self, code: KeyCode) -> Action {
        let Some(detail) = self.detail.as_ref() else {
            return Action::Stay;
        };
        let id = detail.id.clone();
        let found = |c: char| detail.ops(self.collab).into_iter().find(|op| op.key() == c);
        let op = match code {
            KeyCode::Char(c) => found(c),
            _ => None,
        };
        match code {
            KeyCode::Esc | KeyCode::Left | KeyCode::Backspace => {
                self.detail = None;
                Action::Reload
            }
            KeyCode::Char('q') => Action::Close,
            KeyCode::F(5) => Action::Reload,
            KeyCode::Up | KeyCode::Down => {
                let len = self.detail_rows_len();
                if let Some(detail) = self.detail.as_mut() {
                    detail.cursor = step(detail.cursor, len, code);
                }
                Action::Stay
            }
            _ => op.map_or(Action::Stay, |op| self.run(op, id)),
        }
    }

    /// 做一个操作：要输入的先开输入，破坏性的先确认，其余直接发。
    fn run(&mut self, op: Op, id: String) -> Action {
        let by_id = json!({ f::ID: id });
        let by_issue = json!({ f::ISSUE_ID: id });
        let effect = self
            .detail
            .as_ref()
            .and_then(|detail| detail.writeback.clone());
        let effect_id = effect.as_ref().map(|wb| s(wb, d::EFFECT_ID).to_owned());
        let prompt = match op {
            Op::Reply => ask("tui:issues.form.reply", Edit::Reply { id }),
            Op::Reject => ask("tui:issues.form.rejectReason", Edit::Reject { id }),
            Op::Stop => ask("tui:issues.form.stopReason", Edit::Stop { id }),
            Op::WritebackSend => {
                let body = effect.as_ref().map(|wb| s(wb, d::BODY)).unwrap_or_default();
                let label = t("tui:issues.form.writebackBody");
                let edit = Edit::WritebackSend {
                    effect_id: effect_id.unwrap_or_default(),
                };
                Prompt::Form(crate::sync_panels::form::Form::single(label, body), edit)
            }
            Op::Delete => confirm(
                t("tui:issues.deleteConfirm"),
                m::ISSUES_DELETE,
                json!({ f::ID: id, f::CONFIRM: true }),
                "tui:issues.deleted",
            ),
            Op::CapRelease => confirm(
                t("tui:issues.execCap.releaseConfirm"),
                m::ISSUES_EXEC_CAP_RELEASE,
                json!({ f::ISSUE_ID: id, f::CONFIRM: true }),
                "tui:issues.saved",
            ),
            Op::Colleague => {
                let actions = self
                    .detail
                    .as_ref()
                    .map(|detail| super::colleague_actions(detail.issue()));
                self.menu = actions;
                return Action::Stay;
            }
            _ => {
                let request = self.direct(op, by_id, by_issue, effect_id);
                return request.map_or(Action::Stay, Action::Call);
            }
        };
        self.prompt = Some(prompt);
        Action::Stay
    }

    /// 不用输入、不用确认的操作。
    fn direct(
        &self,
        op: Op,
        by_id: Value,
        by_issue: Value,
        effect_id: Option<String>,
    ) -> Option<crate::sync_panels::Request> {
        let by_effect = json!({ f::EFFECT_ID: effect_id.unwrap_or_default() });
        let private = self
            .detail
            .as_ref()
            .is_some_and(|detail| detail.todo()[i::PRIVATE].as_bool() == Some(true));
        let with = |mut params: Value, key: &str, value: bool| {
            params[key] = Value::from(value);
            params
        };
        let done = "tui:issues.saved";
        let (method, params, done) = match op {
            Op::Accept => (m::ISSUES_REVIEW, with(by_id, f::ACCEPT, true), done),
            Op::Deny => (
                m::ISSUES_ESCALATION_DECIDE,
                with(by_id, f::APPROVE, false),
                done,
            ),
            Op::Private => (
                m::ISSUES_SET_PRIVATE,
                with(by_id, f::IS_PRIVATE, !private),
                done,
            ),
            Op::Restore => (m::ISSUES_RESTORE, by_id, "tui:issues.restored"),
            Op::WritebackOpen => (m::ISSUES_WRITEBACK_OPEN, by_issue, done),
            Op::WritebackSkip => (m::ISSUES_WRITEBACK_SKIP, by_effect, done),
            Op::WritebackRetry => (m::ISSUES_WRITEBACK_RETRY, by_effect, done),
            Op::CapRevoke => (m::ISSUES_EXEC_CAP_REVOKE, by_issue, done),
            Op::CapClear => (m::ISSUES_EXEC_CAP_CLEAR, by_issue, done),
            _ => return None,
        };
        Some(write(method, params, done))
    }
}

/// 进度一句：有计划写「完成 n / m 步」，没计划不写。
pub fn progress_line(progress: &Value) -> Option<String> {
    let total = progress[d::TOTAL].as_u64().filter(|total| *total > 0)?;
    let done = progress[d::DONE].as_u64().unwrap_or(0).to_string();
    let total = total.to_string();
    Some(tf(
        "tui:issues.progress",
        &[("done", &done), ("total", &total)],
    ))
}
