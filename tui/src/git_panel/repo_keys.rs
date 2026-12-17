//! `/git` 各页签的按键 → 宿主调用（请求体照图形版同名命令，camelCase），以及输入交上来之后发什么。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::repo::{Ask, GitPanel, Tab};
use super::repo_rows::Target;
use super::Action;
use crate::i18n::{t, tf};
use crate::protocol::git::{fields, methods, reply, request, values};

/// 「名字 <邮箱>」里拆邮箱用的两个括号。
const EMAIL_OPEN: char = '<';
const EMAIL_CLOSE: char = '>';

impl GitPanel {
    pub(super) fn target(&self) -> Option<Target> {
        self.targets().into_iter().nth(self.cursor)
    }

    pub(super) fn tab_key(&mut self, code: KeyCode) -> Action {
        match self.tab {
            Tab::Changes => self.changes_key(code),
            Tab::Branches => self.branches_key(code),
            Tab::Remotes => self.remotes_key(code),
            Tab::Worktrees => self.worktrees_key(code),
        }
    }

    fn changes_key(&mut self, code: KeyCode) -> Action {
        let is_repo = self.status[reply::IS_REPO].as_bool() == Some(true);
        match (code, self.target()) {
            (KeyCode::Char('i'), _) if !is_repo => {
                self.call(methods::ENSURE_REPO, json!({}), "tui:git.done.init")
            }
            (KeyCode::Char(' '), Some(Target::Change(path))) => {
                if !self.skipped.remove(&path) {
                    self.skipped.insert(path);
                }
                Action::Stay
            }
            (KeyCode::Char('c'), _) => self.open_form(Ask::Commit, &["tui:git.form.message"]),
            (KeyCode::Char('f'), _) => self.call(methods::FETCH, json!({}), "tui:git.done.fetch"),
            (KeyCode::Char('u' | 'U'), _) => {
                let mode = if code == KeyCode::Char('u') {
                    values::PULL_FF_ONLY
                } else {
                    values::PULL_MERGE
                };
                self.call(
                    methods::PULL,
                    json!({ fields::MODE: mode }),
                    "tui:git.done.pull",
                )
            }
            (KeyCode::Char('p'), _) => self.push(None),
            (KeyCode::Char('P'), _) => self.call(methods::PUSH_ALL, json!({}), "tui:git.done.push"),
            (KeyCode::Char('r'), Some(Target::Conflict(path))) if self.setup.merge_on => {
                let mut action = self.call(
                    methods::MARK_RESOLVED,
                    json!({ fields::PATHS: [path] }),
                    "tui:git.done.resolved",
                );
                if let Action::Call(call) = &mut action {
                    call.then = super::Then::Resolve;
                }
                action
            }
            (KeyCode::Char('a'), _) if self.setup.merge_on && self.merging() => self.ask(
                methods::MERGE_ABORT,
                json!({}),
                "tui:git.done.mergeAbort",
                t("tui:git.confirmMergeAbort"),
            ),
            (KeyCode::Char('s'), Some(Target::Stash(commit))) => self.call(
                methods::STASH_RESTORE,
                json!({ fields::COMMIT: commit }),
                "tui:git.done.stashRestore",
            ),
            (KeyCode::Char('d'), Some(Target::Stash(commit))) => self.ask(
                methods::STASH_DROP,
                json!({ fields::COMMIT: commit }),
                "tui:git.done.stashDrop",
                t("tui:git.confirmStashDrop"),
            ),
            (KeyCode::Char('I'), _) => self.open_form(Ask::Identity, &["tui:git.form.identity"]),
            _ => Action::Stay,
        }
    }

    /// 推送当前分支：还没有上游时顺手设上游（同图形版首次推送）。
    fn push(&self, remote: Option<String>) -> Action {
        let upstream = &self.status[reply::TRACKING][reply::UPSTREAM];
        let request = json!({
            request::REMOTE: remote,
            request::SET_UPSTREAM: upstream.is_null(),
            request::URL: Value::Null,
        });
        self.call(
            methods::PUSH,
            json!({ fields::REQUEST: request }),
            "tui:git.done.push",
        )
    }

    fn switch(&self, branch: &str, track: Option<&str>, stash: bool) -> Action {
        let strategy = if stash {
            values::DIRTY_STASH
        } else {
            values::DIRTY_CARRY
        };
        let request = json!({
            request::BRANCH: branch,
            request::CREATE: track.is_some(),
            request::TRACK: track,
            request::DIRTY_STRATEGY: strategy,
        });
        self.call(
            methods::SWITCH,
            json!({ fields::REQUEST: request }),
            "tui:git.done.switch",
        )
    }

    fn branches_key(&mut self, code: KeyCode) -> Action {
        let dirty = self.branches[reply::DIRTY].as_bool() == Some(true);
        match (code, self.target()) {
            (KeyCode::Char('n'), _) => self.open_form(Ask::NewBranch, &["tui:git.form.branch"]),
            (
                KeyCode::Enter | KeyCode::Char('s'),
                Some(Target::Local {
                    name,
                    current: false,
                }),
            ) => self.switch(&name, None, code == KeyCode::Char('s')),
            (KeyCode::Enter | KeyCode::Char('s'), Some(Target::RemoteBranch { name, branch })) => {
                self.switch(&branch, Some(&name), code == KeyCode::Char('s'))
            }
            (KeyCode::Char('m'), Some(target)) if self.setup.merge_on => {
                let (branch, remote) = match target {
                    Target::Local {
                        name,
                        current: false,
                    } => (name, false),
                    Target::RemoteBranch { name, .. } => (name, true),
                    _ => return Action::Stay,
                };
                let text = tf("tui:git.confirmMerge", &[("branch", &branch)]);
                let request = json!({
                    request::BRANCH: branch,
                    request::REMOTE: remote,
                    request::STASH_FIRST: dirty,
                });
                self.ask(
                    methods::MERGE,
                    json!({ fields::REQUEST: request }),
                    "tui:git.done.merge",
                    text,
                )
            }
            (KeyCode::Char('w'), Some(target)) if self.setup.worktree_on => {
                let (branch, create, track) = match target {
                    Target::Local { name, .. } => (name, false, None),
                    Target::RemoteBranch { name, branch } => (branch, true, Some(name)),
                    _ => return Action::Stay,
                };
                let request = json!({
                    request::BRANCH: branch,
                    request::CREATE: create,
                    request::TRACK: track,
                });
                self.call(
                    methods::WORKTREE_OPEN,
                    json!({ fields::REQUEST: request }),
                    "tui:git.done.worktreeOpen",
                )
            }
            _ => Action::Stay,
        }
    }

    fn remotes_key(&mut self, code: KeyCode) -> Action {
        match (code, self.target()) {
            (KeyCode::Char('n'), _) => self.open_form(
                Ask::RemoteAdd,
                &["tui:git.form.remoteName", "tui:git.form.url"],
            ),
            (KeyCode::Char('a'), Some(Target::Remote(remote) | Target::PushUrl { remote, .. })) => {
                self.open_form(Ask::PushUrlAdd(remote), &["tui:git.form.url"])
            }
            (KeyCode::Char('d'), Some(Target::PushUrl { remote, url })) => {
                let text = tf("tui:git.confirmPushUrlRemove", &[("url", &url)]);
                let extra = json!({ fields::REMOTE: remote, fields::URL: url });
                self.ask(methods::PUSH_URL_REMOVE, extra, "tui:git.done.remote", text)
            }
            (KeyCode::Char('p'), Some(Target::Remote(remote) | Target::PushUrl { remote, .. })) => {
                self.push(Some(remote))
            }
            _ => Action::Stay,
        }
    }

    fn worktrees_key(&mut self, code: KeyCode) -> Action {
        let thread_id = self.setup.thread_id.clone();
        match (code, self.target(), thread_id) {
            (KeyCode::Char('b'), Some(Target::Worktree { id, .. }), Some(thread_id)) => self.call(
                methods::WORKTREE_BIND,
                json!({ fields::ID: id, fields::THREAD_ID: thread_id }),
                "tui:git.done.worktreeBind",
            ),
            (KeyCode::Char('u'), _, Some(thread_id)) => self.ask(
                methods::WORKTREE_UNBIND,
                json!({ fields::THREAD_ID: thread_id }),
                "tui:git.done.worktreeUnbind",
                t("tui:git.confirmWorktreeUnbind"),
            ),
            (
                KeyCode::Char('d'),
                Some(Target::Worktree {
                    id,
                    branch,
                    closable: true,
                }),
                _,
            ) => {
                let text = tf("tui:git.confirmWorktreeClose", &[("branch", &branch)]);
                self.ask(
                    methods::WORKTREE_CLOSE,
                    json!({ fields::ID: id }),
                    "tui:git.done.worktreeClose",
                    text,
                )
            }
            _ => Action::Stay,
        }
    }

    /// 输入交上来了：按是哪一项发。
    pub(super) fn submit(&mut self, ask: Ask, answers: Vec<String>) -> Action {
        let first = answers
            .first()
            .map(|v| v.trim().to_owned())
            .unwrap_or_default();
        if first.is_empty() {
            return Action::Stay;
        }
        match ask {
            Ask::Commit => {
                let mode = if self.merging() {
                    values::COMMIT_MERGE
                } else {
                    values::COMMIT_NORMAL
                };
                let request = json!({
                    request::PATHS: self.commit_paths(),
                    request::MESSAGE: first,
                    request::MODE: mode,
                });
                self.call(
                    methods::COMMIT,
                    json!({ fields::REQUEST: request }),
                    "tui:git.done.commitPlain",
                )
            }
            Ask::NewBranch => {
                let request = json!({
                    request::BRANCH: first,
                    request::CREATE: true,
                    request::TRACK: Value::Null,
                    request::DIRTY_STRATEGY: values::DIRTY_CARRY,
                });
                self.call(
                    methods::SWITCH,
                    json!({ fields::REQUEST: request }),
                    "tui:git.done.switch",
                )
            }
            Ask::Identity => match split_identity(&first) {
                Some((name, email)) => {
                    let request = json!({
                        request::NAME: name,
                        request::EMAIL: email,
                        request::SCOPE: values::IDENTITY_LOCAL,
                    });
                    self.call(
                        methods::IDENTITY_SET,
                        json!({ fields::REQUEST: request }),
                        "tui:git.done.identity",
                    )
                }
                None => {
                    self.error = Some(t("tui:git.form.identityInvalid"));
                    Action::Stay
                }
            },
            Ask::RemoteAdd => {
                let url = answers
                    .get(1)
                    .map(|v| v.trim().to_owned())
                    .unwrap_or_default();
                let extra = json!({ fields::NAME: first, fields::URL: url });
                self.call(methods::REMOTE_ADD, extra, "tui:git.done.remote")
            }
            Ask::PushUrlAdd(remote) => {
                let extra = json!({ fields::REMOTE: remote, fields::URL: first });
                self.call(methods::PUSH_URL_ADD, extra, "tui:git.done.remote")
            }
        }
    }
}

/// 「名字 <邮箱>」拆成两段；缺一段为 `None`。
pub(super) fn split_identity(text: &str) -> Option<(String, String)> {
    let (name, rest) = text.split_once(EMAIL_OPEN)?;
    let email = rest.trim_end().strip_suffix(EMAIL_CLOSE)?.trim();
    let name = name.trim();
    (!name.is_empty() && !email.is_empty()).then(|| (name.to_owned(), email.to_owned()))
}
