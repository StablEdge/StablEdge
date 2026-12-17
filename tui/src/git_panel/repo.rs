//! `/git` 面板的状态：看哪个根、哪个页签、拉回来的数据、确认与输入；拉什么、收下结果、按键分派。
//! 各页签自己的按键在 [`super::repo_keys`]，各页签的行在 [`super::repo_rows`]，画面在 [`super::repo_view`]。

use std::collections::BTreeSet;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{params, Action, Call, Load, Pending, Slot, Then};
use crate::i18n::{t, tf};
use crate::protocol::git::{fields, methods, reply, request, values};
use crate::sync_panels::form::{Form, FormStep};
use crate::sync_panels::{s, step};

/// 页签。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
    Changes,
    Branches,
    Remotes,
    Worktrees,
}

/// 正在输入的是哪一项。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ask {
    Commit,
    NewBranch,
    Identity,
    RemoteAdd,
    /// 给这个远端加推送地址。
    PushUrlAdd(String),
}

/// 打开面板时 App 给的东西。
pub struct GitSetup {
    pub roots: Vec<String>,
    pub workspace: Option<String>,
    pub thread_id: Option<String>,
    /// 起草提交说明用的模型（同图形版：当前对话的模型）。
    pub model: String,
    pub merge_on: bool,
    pub worktree_on: bool,
}

pub struct GitPanel {
    pub(super) setup: GitSetup,
    /// 正在看 `setup.roots` 的第几个（子仓库拉到状态后追加在后面）。
    pub(super) at: usize,
    pub(super) tab: Tab,
    pub(super) cursor: usize,
    pub(super) status: Value,
    pub(super) branches: Value,
    pub(super) worktrees: Value,
    pub(super) error: Option<String>,
    pub(super) pending: Option<Pending>,
    pub(super) form: Option<(Ask, Form)>,
    /// 切分支 / 合并时自动暂存、还能恢复的那条（`GitStashEntry`）。
    pub(super) stash: Option<Value>,
    /// 提交时不勾选的文件（默认全勾）。
    pub(super) skipped: BTreeSet<String>,
}

impl GitPanel {
    pub fn new(setup: GitSetup) -> Self {
        Self {
            setup,
            at: 0,
            tab: Tab::Changes,
            cursor: 0,
            status: Value::Null,
            branches: Value::Null,
            worktrees: Value::Null,
            error: None,
            pending: None,
            form: None,
            stash: None,
            skipped: BTreeSet::new(),
        }
    }

    pub fn root(&self) -> &str {
        self.setup
            .roots
            .get(self.at)
            .map(String::as_str)
            .unwrap_or_default()
    }

    /// 本页签能用的页签顺序（没有工作树能力就不列工作树）。
    pub(super) fn tabs(&self) -> Vec<Tab> {
        let mut tabs = vec![Tab::Changes, Tab::Branches, Tab::Remotes];
        if self.setup.worktree_on {
            tabs.push(Tab::Worktrees);
        }
        tabs
    }

    /// `{root, workspace?}` 并上 `extra`。
    pub(super) fn params(&self, extra: Value) -> Value {
        params::with_root(self.root(), self.setup.workspace.as_deref(), extra)
    }

    /// 拼一次调用。
    pub(super) fn call(&self, method: &'static str, extra: Value, done: &'static str) -> Action {
        Action::Call(Call {
            method,
            params: self.params(extra),
            done,
            then: Then::Reload,
        })
    }

    /// 破坏性操作：先问一句。
    pub(super) fn ask(
        &mut self,
        method: &'static str,
        extra: Value,
        done: &'static str,
        text: String,
    ) -> Action {
        let call = Call {
            method,
            params: self.params(extra),
            done,
            then: Then::Reload,
        };
        self.pending = Some(params::confirm(call, text));
        Action::Stay
    }

    pub(super) fn open_form(&mut self, ask: Ask, labels: &[&str]) -> Action {
        let labels = labels.iter().map(|key| t(key)).collect();
        self.form = Some((ask, Form::new(labels, false)));
        Action::Stay
    }

    /// 状态总在拉（页签行上方要显示分支和上游），再加当前页签要的。
    pub fn loads(&mut self) -> Vec<Load> {
        self.error = None;
        let mut out = vec![Load {
            method: methods::STATUS,
            params: self.params(json!({})),
            slot: Slot::Status,
        }];
        let extra = match self.tab {
            Tab::Branches => Some((methods::BRANCHES, Slot::Branches)),
            Tab::Worktrees => Some((methods::WORKTREE_LIST, Slot::Worktrees)),
            Tab::Changes | Tab::Remotes => None,
        };
        if let Some((method, slot)) = extra {
            out.push(Load {
                method,
                params: self.params(json!({})),
                slot,
            });
        }
        out
    }

    pub fn fill(&mut self, slot: Slot, result: Result<Value, String>) {
        let value = match result {
            Ok(value) => value,
            Err(error) => {
                self.error = Some(error);
                return;
            }
        };
        match slot {
            Slot::Status => {
                for nested in params::strings(&value[reply::NESTED_REPO_ROOTS]) {
                    if !self
                        .setup
                        .roots
                        .iter()
                        .any(|r| params::same_root(r, &nested))
                    {
                        self.setup.roots.push(nested);
                    }
                }
                self.status = value;
            }
            Slot::Branches => self.branches = value,
            Slot::Worktrees => self.worktrees = value,
            Slot::SubagentBranches => {}
        }
    }

    /// 写操作成功：记下能恢复的暂存、起草的说明、还有冲突标记的文件；返回要换掉默认提示的话。
    pub fn accept(&mut self, method: &str, then: Then, result: &Value) -> Option<String> {
        if let Some(entry) = result
            .get(reply::RESTORABLE_STASH)
            .filter(|v| v.is_object())
        {
            self.stash = Some(entry.clone());
        }
        match (then, method) {
            (Then::Suggest, _) => {
                if let Some((_, form)) = self.form.as_mut() {
                    form.values[0] = s(result, reply::MESSAGE).to_owned();
                }
                Some(t("tui:git.done.suggested"))
            }
            (Then::Resolve, _) => self.resolve_left(result),
            (_, methods::STASH_RESTORE | methods::STASH_DROP) => {
                self.stash = None;
                None
            }
            (_, methods::COMMIT) => {
                self.skipped.clear();
                Some(tf(
                    "tui:git.done.commit",
                    &[("short", s(result, reply::SHORT))],
                ))
            }
            (_, methods::MERGE | methods::PULL) if conflicted(result) => {
                Some(t("tui:git.done.conflict"))
            }
            (_, methods::PUSH) if s(result, reply::OUTCOME) == values::PUSH_PARTIAL => {
                Some(t("tui:git.done.pushPartial"))
            }
            _ => None,
        }
    }

    /// 标记已解决之后：还有冲突标记的文件问一句「仍要标记」，确认后带 `force: true` 重发。
    fn resolve_left(&mut self, result: &Value) -> Option<String> {
        let left = params::strings(&result[reply::WITH_MARKERS]);
        if left.is_empty() {
            return None;
        }
        let count = left.len().to_string();
        let call = Call {
            method: methods::MARK_RESOLVED,
            params: self.params(json!({ fields::PATHS: left, fields::FORCE: true })),
            done: "tui:git.done.resolved",
            then: Then::Reload,
        };
        self.pending = Some(Pending {
            text: tf("tui:git.confirmForceResolve", &[("count", &count)]),
            call,
        });
        Some(t("tui:git.done.markersLeft"))
    }

    pub fn key(&mut self, code: KeyCode) -> Action {
        if let Some(action) = Pending::key(&mut self.pending, code) {
            return action;
        }
        if let Some((ask, mut form)) = self.form.take() {
            if code == KeyCode::Tab && ask == Ask::Commit {
                let call = self.suggest_call();
                self.form = Some((ask, form));
                return call;
            }
            return match form.key(code) {
                FormStep::Stay => {
                    self.form = Some((ask, form));
                    Action::Stay
                }
                FormStep::Cancel => Action::Stay,
                FormStep::Done(answers) => self.submit(ask, answers),
            };
        }
        match code {
            KeyCode::Esc | KeyCode::Char('q') => Action::Close,
            KeyCode::F(5) => Action::Reload,
            KeyCode::Tab | KeyCode::BackTab => {
                let tabs = self.tabs();
                let at = tabs.iter().position(|tab| *tab == self.tab).unwrap_or(0);
                let next = if code == KeyCode::Tab {
                    (at + 1) % tabs.len()
                } else {
                    (at + tabs.len() - 1) % tabs.len()
                };
                self.tab = tabs[next];
                self.cursor = 0;
                Action::Reload
            }
            KeyCode::Up | KeyCode::Down => {
                self.cursor = step(self.cursor, self.targets().len(), code);
                Action::Stay
            }
            KeyCode::Char('g') if self.setup.roots.len() > 1 => {
                self.at = (self.at + 1) % self.setup.roots.len();
                self.status = Value::Null;
                self.cursor = 0;
                Action::Reload
            }
            KeyCode::Char('x') => self.call(methods::CANCEL, json!({}), "tui:git.done.cancel"),
            KeyCode::Char('A') => self.assist_call(),
            _ => self.tab_key(code),
        }
    }

    /// Tab：让模型起草提交说明（同图形版，用当前对话的模型）。
    fn suggest_call(&self) -> Action {
        let request = json!({
            request::KIND: values::SUGGEST_COMMIT,
            request::PATHS: self.commit_paths(),
            request::TARGET: Value::Null,
            request::MODEL_KEY: self.setup.model,
            request::UI_LOCALE: crate::i18n::current_locale(),
        });
        Action::Call(Call {
            method: methods::SUGGEST,
            params: self.params(json!({ fields::REQUEST: request })),
            done: "tui:git.done.suggested",
            then: Then::Suggest,
        })
    }

    fn assist_call(&self) -> Action {
        let conflicts = params::strings(&self.status[reply::CONFLICTS]);
        let request = params::assist_request(&conflicts, &self.commit_paths());
        Action::Call(Call {
            method: methods::ASSIST_CONTEXT,
            params: self.params(json!({ fields::REQUEST: request })),
            done: "tui:git.done.assist",
            then: Then::Compose,
        })
    }

    /// 勾选要提交的文件（绝对路径，来自 `git.status.changes`）。
    pub(super) fn commit_paths(&self) -> Vec<String> {
        self.status[reply::CHANGES]
            .as_array()
            .into_iter()
            .flatten()
            .map(|change| s(change, reply::PATH).to_owned())
            .filter(|path| !path.is_empty() && !self.skipped.contains(path))
            .collect()
    }

    /// 正在合并（冲突都解决了，等提交）或还有冲突。
    pub(super) fn merging(&self) -> bool {
        matches!(
            s(&self.status, reply::OPERATION),
            values::OP_MERGING | values::OP_CONFLICTED
        )
    }
}

/// 合并 / 拉取的结果是冲突。
fn conflicted(result: &Value) -> bool {
    s(result, reply::OUTCOME) == values::OUTCOME_CONFLICT
}
