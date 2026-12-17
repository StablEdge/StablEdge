//! `/branches`：本对话的子代理分支（看补丁、合并进集成分支、丢弃、把集成分支应用到执行根目录）和
//! 研究子代理的报告（存进项目的 `docs/subagent-reports/`）。合并、丢弃、应用先确认再带 `confirm: true`。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{params, Action, Call, Load, Pending, Slot, Then};
use crate::i18n::{t, tf};
use crate::protocol::git::{fields, reply, subagent_methods as methods, values};
use crate::sync_panels::form::{Form, FormStep};
use crate::sync_panels::{label_or_raw, s, step};

/// 已经跑完的一个子代理（从对话流里取）：id、名字、任务。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Worker {
    pub id: String,
    pub name: String,
    pub task: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Tab {
    Branches,
    Reports,
}

pub struct BranchesPanel {
    pub(super) thread_id: String,
    pub(super) workers: Vec<Worker>,
    pub(super) report_on: bool,
    pub(super) tab: Tab,
    pub(super) cursor: usize,
    list: Value,
    pub(super) error: Option<String>,
    pub(super) pending: Option<Pending>,
    /// 存报告时输入标题：给哪个子代理。
    pub(super) form: Option<(String, Form)>,
    /// 正在看的补丁（按行）。
    pub(super) diff: Option<Vec<String>>,
}

impl BranchesPanel {
    pub fn new(thread_id: String, workers: Vec<Worker>, report_on: bool) -> Self {
        Self {
            thread_id,
            workers,
            report_on,
            tab: Tab::Branches,
            cursor: 0,
            list: Value::Null,
            error: None,
            pending: None,
            form: None,
            diff: None,
        }
    }

    pub(super) fn branches(&self) -> Vec<Value> {
        self.list[reply::BRANCHES]
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    fn len(&self) -> usize {
        match (&self.diff, self.tab) {
            (Some(lines), _) => lines.len(),
            (None, Tab::Branches) => self.branches().len(),
            (None, Tab::Reports) => self.workers.len(),
        }
    }

    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        vec![Load {
            method: methods::BRANCH_LIST,
            params: json!({ fields::THREAD_ID: self.thread_id }),
            slot: Slot::SubagentBranches,
        }]
    }

    pub fn fill(&mut self, result: Result<Value, String>) {
        match result {
            Ok(value) => self.list = value,
            Err(error) => self.error = Some(error),
        }
    }

    fn call(&self, method: &'static str, extra: Value, done: &'static str, then: Then) -> Call {
        let mut params = json!({ fields::THREAD_ID: self.thread_id });
        if let (Value::Object(out), Value::Object(extra)) = (&mut params, extra) {
            out.extend(extra);
        }
        Call {
            method,
            params,
            done,
            then,
        }
    }

    fn ask(&mut self, call: Call, text: String) -> Action {
        self.pending = Some(params::confirm(call, text));
        Action::Stay
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if let Some(action) = Pending::key(&mut self.pending, code) {
            return action;
        }
        if let Some((worker, mut form)) = self.form.take() {
            return match form.key(code) {
                FormStep::Stay => {
                    self.form = Some((worker, form));
                    Action::Stay
                }
                FormStep::Cancel => Action::Stay,
                FormStep::Done(answers) => {
                    let title = answers.into_iter().next().unwrap_or_default();
                    let extra = json!({ fields::WORKER_ID: worker, fields::TITLE: title.trim() });
                    Action::Call(self.call(
                        methods::REPORT_SAVE,
                        extra,
                        "tui:subagentBranches.reportSaved",
                        Then::Reload,
                    ))
                }
            };
        }
        match code {
            KeyCode::Esc if self.diff.is_some() => {
                self.diff = None;
                self.cursor = 0;
                Action::Stay
            }
            KeyCode::Esc | KeyCode::Char('q') => Action::Close,
            KeyCode::F(5) => Action::Reload,
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.len(), code);
                Action::Stay
            }
            KeyCode::Tab if self.report_on && self.diff.is_none() => {
                self.tab = if self.tab == Tab::Branches {
                    Tab::Reports
                } else {
                    Tab::Branches
                };
                self.cursor = 0;
                Action::Stay
            }
            _ if self.diff.is_some() => Action::Stay,
            _ if self.tab == Tab::Reports => self.report_key(code),
            _ => self.branch_key(code),
        }
    }

    fn report_key(&mut self, code: KeyCode) -> Action {
        let Some(worker) = self.workers.get(self.cursor).cloned() else {
            return Action::Stay;
        };
        if code == KeyCode::Enter {
            self.form = Some((
                worker.id,
                Form::single(t("tui:subagentBranches.form.title"), &worker.name),
            ));
        }
        Action::Stay
    }

    fn branch_key(&mut self, code: KeyCode) -> Action {
        let Some(branch) = self.branches().into_iter().nth(self.cursor) else {
            return Action::Stay;
        };
        let name = s(&branch, reply::NAME).to_owned();
        let integration = s(&branch, reply::KIND) == values::BRANCH_INTEGRATION;
        let named = json!({ fields::NAME: name });
        match code {
            KeyCode::Enter => Action::Call(self.call(
                methods::BRANCH_DIFF,
                named,
                "tui:subagentBranches.diffShown",
                Then::Diff,
            )),
            KeyCode::Char('m' | 'S') if !integration => {
                let strategy = if code == KeyCode::Char('S') {
                    values::STRATEGY_SQUASH
                } else {
                    values::STRATEGY_MERGE
                };
                let extra = json!({ fields::NAME: name, fields::STRATEGY: strategy });
                let call = self.call(
                    methods::BRANCH_MERGE,
                    extra,
                    "tui:subagentBranches.merged",
                    Then::Reload,
                );
                self.ask(
                    call,
                    tf("tui:subagentBranches.confirmMerge", &[("name", &name)]),
                )
            }
            KeyCode::Char('d') => {
                let call = self.call(
                    methods::BRANCH_DELETE,
                    named,
                    "tui:subagentBranches.deleted",
                    Then::Reload,
                );
                self.ask(
                    call,
                    tf("tui:subagentBranches.confirmDelete", &[("name", &name)]),
                )
            }
            KeyCode::Char('a') if integration => {
                let extra = json!({ fields::REPO_KEY: s(&branch, reply::REPO_KEY) });
                let call = self.call(
                    methods::INTEGRATION_APPLY,
                    extra,
                    "tui:subagentBranches.applied",
                    Then::Reload,
                );
                self.ask(call, t("tui:subagentBranches.confirmApply"))
            }
            _ => Action::Stay,
        }
    }

    /// 写操作成功：补丁放进面板；合并、应用的结果不是成功时换一句说明；存报告报出路径。
    pub fn accept(&mut self, method: &str, then: Then, result: &Value) -> Option<String> {
        if then == Then::Diff {
            let mut lines: Vec<String> =
                s(result, reply::PATCH).lines().map(str::to_owned).collect();
            if result[reply::TRUNCATED].as_bool() == Some(true) {
                lines.push(t("tui:subagentBranches.diffTruncated"));
            }
            self.diff = Some(lines);
            self.cursor = 0;
            return Some(t("tui:subagentBranches.diffShown"));
        }
        let status = s(result, reply::STATUS);
        match method {
            methods::REPORT_SAVE => Some(tf(
                "tui:subagentBranches.reportSaved",
                &[("path", s(result, fields::PATH))],
            )),
            methods::BRANCH_MERGE if status == values::OUTCOME_CONFLICT => {
                let count = params::strings(&result[reply::CONFLICT_FILES])
                    .len()
                    .to_string();
                Some(tf(
                    "tui:subagentBranches.mergeConflict",
                    &[("count", &count)],
                ))
            }
            methods::INTEGRATION_APPLY => Some(label_or_raw("tui:subagentBranches.apply.", status)),
            _ => None,
        }
    }
}
