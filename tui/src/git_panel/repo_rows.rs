//! `/git` 各页签的行：改动 / 冲突 / 自动暂存、本地与远程分支、远端与推送地址、分支工作树。
//! 可选的行带上它指的东西（[`Target`]），按键按光标落在哪个 [`Target`] 上办事。

use serde_json::Value;

use super::repo::{GitPanel, Tab};
use crate::i18n::{t, tf};
use crate::protocol::git::{reply, values};
use crate::sync_panels::{label_or_raw, s, Row};
use crate::theme::Tone;

/// 提交说明里勾选 / 没勾的标记。
const CHECKED: &str = "[x]";
const UNCHECKED: &str = "[ ]";
/// 当前分支的标记。
const CURRENT_MARK: &str = "*";
/// 暂存提交号显示几位。
const SHORT_SHA: usize = 8;

/// 光标能落的一行指的是什么。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Change(String),
    Conflict(String),
    /// 自动暂存的提交号。
    Stash(String),
    Local {
        name: String,
        current: bool,
    },
    /// 远程分支：`name` 是 `origin/x`，`branch` 是 `x`。
    RemoteBranch {
        name: String,
        branch: String,
    },
    Remote(String),
    PushUrl {
        remote: String,
        url: String,
    },
    Worktree {
        id: String,
        branch: String,
        closable: bool,
    },
}

fn items(value: &Value, key: &str) -> Vec<Value> {
    value[key].as_array().cloned().unwrap_or_default()
}

fn num(value: &Value, key: &str) -> u64 {
    value[key].as_u64().unwrap_or_default()
}

impl GitPanel {
    /// 当前页签的各行，可选的行带上它指的东西。
    pub(super) fn entries(&self) -> Vec<(Row, Option<Target>)> {
        match self.tab {
            Tab::Changes => self.change_entries(),
            Tab::Branches => self.branch_entries(),
            Tab::Remotes => self.remote_entries(),
            Tab::Worktrees => self.worktree_entries(),
        }
    }

    pub(super) fn targets(&self) -> Vec<Target> {
        self.entries()
            .into_iter()
            .filter_map(|(_, target)| target)
            .collect()
    }

    /// 路径显示成相对当前根的（宿主给的是绝对路径）。
    fn shown_path<'a>(&self, path: &'a str) -> &'a str {
        let root = self.root();
        path.strip_prefix(root)
            .map(|rest| rest.trim_start_matches(['/', '\\']))
            .filter(|rest| !rest.is_empty())
            .unwrap_or(path)
    }

    fn change_entries(&self) -> Vec<(Row, Option<Target>)> {
        let mut out = Vec::new();
        if let Some(stash) = &self.stash {
            let commit = s(stash, reply::COMMIT).to_owned();
            let branch = s(stash, reply::BRANCH);
            let short: String = commit.chars().take(SHORT_SHA).collect();
            out.push((Row::heading(t("tui:git.heading.stash")), None));
            let left = tf("tui:git.stashRow", &[("branch", branch)]);
            out.push((
                Row::item(left, short, Tone::Warning),
                Some(Target::Stash(commit)),
            ));
        }
        let conflicts = super::params::strings(&self.status[reply::CONFLICTS]);
        if !conflicts.is_empty() {
            out.push((Row::heading(t("tui:git.heading.conflicts")), None));
            for path in conflicts {
                let row = Row::item(self.shown_path(&path), "", Tone::Danger);
                out.push((row, Some(Target::Conflict(path))));
            }
        }
        let changes = items(&self.status, reply::CHANGES);
        if !changes.is_empty() {
            let count = changes.len().to_string();
            out.push((
                Row::heading(tf("tui:git.heading.changes", &[("count", &count)])),
                None,
            ));
        }
        for change in changes {
            let path = s(&change, reply::PATH).to_owned();
            let mark = if self.skipped.contains(&path) {
                UNCHECKED
            } else {
                CHECKED
            };
            let left = format!("{mark} {}", self.shown_path(&path));
            let right = label_or_raw("tui:git.change.", s(&change, reply::STATUS));
            out.push((
                Row::item(left, right, Tone::Strong),
                Some(Target::Change(path)),
            ));
        }
        out
    }

    fn branch_entries(&self) -> Vec<(Row, Option<Target>)> {
        let mut out = Vec::new();
        let local = items(&self.branches, reply::LOCAL);
        if !local.is_empty() {
            out.push((Row::heading(t("tui:git.heading.local")), None));
        }
        for branch in local {
            let name = s(&branch, reply::NAME).to_owned();
            let current = branch[reply::IS_CURRENT].as_bool() == Some(true);
            let mark = if current { CURRENT_MARK } else { " " };
            let mut right = tracking_text(&branch);
            let elsewhere = s(&branch, reply::CHECKED_OUT_AT);
            if !elsewhere.is_empty() && !current {
                right = tf("tui:git.checkedOutAt", &[("dir", elsewhere)]);
            }
            let tone = if current { Tone::Accent } else { Tone::Strong };
            let row = Row::item(format!("{mark} {name}"), right, tone);
            out.push((row, Some(Target::Local { name, current })));
        }
        let remote = items(&self.branches, reply::REMOTE);
        if !remote.is_empty() {
            out.push((Row::heading(t("tui:git.heading.remote")), None));
        }
        for branch in remote {
            let name = s(&branch, reply::NAME).to_owned();
            let target = Target::RemoteBranch {
                name: name.clone(),
                branch: s(&branch, reply::BRANCH).to_owned(),
            };
            out.push((
                Row::item(format!("  {name}"), "", Tone::Muted),
                Some(target),
            ));
        }
        out
    }

    fn remote_entries(&self) -> Vec<(Row, Option<Target>)> {
        let mut out = Vec::new();
        for remote in items(&self.status, reply::REMOTES) {
            let name = s(&remote, reply::NAME).to_owned();
            let url = s(&remote, reply::DISPLAY_URL);
            out.push((
                Row::item(name.clone(), url, Tone::Strong),
                Some(Target::Remote(name.clone())),
            ));
            for push in super::params::strings(&remote[reply::PUSH_URLS]) {
                let left = tf("tui:git.pushUrlRow", &[("url", &push)]);
                let target = Target::PushUrl {
                    remote: name.clone(),
                    url: push,
                };
                out.push((Row::item(left, "", Tone::Muted), Some(target)));
            }
        }
        out
    }

    fn worktree_entries(&self) -> Vec<(Row, Option<Target>)> {
        items(&self.worktrees, reply::WORKTREES)
            .into_iter()
            .map(|tree| {
                let branch = s(&tree, reply::BRANCH).to_owned();
                let bound = items(&tree, reply::BOUND_THREADS).len().to_string();
                let right = tf(
                    "tui:git.worktreeRow",
                    &[("dir", s(&tree, reply::DIR)), ("count", &bound)],
                );
                let tone = if tree[reply::DIRTY].as_bool() == Some(true) {
                    Tone::Warning
                } else {
                    Tone::Strong
                };
                let target = Target::Worktree {
                    id: s(&tree, reply::ID).to_owned(),
                    branch: branch.clone(),
                    closable: s(&tree, reply::KIND) == values::WORKTREE_USER_BRANCH,
                };
                (Row::item(branch, right, tone), Some(target))
            })
            .collect()
    }
}

/// 上游与领先 / 落后（`GitTracking` 与 `GitBranchInfo` 字段名相同）；没有上游时说没有。
pub(super) fn tracking_text(value: &Value) -> String {
    let upstream = s(value, reply::UPSTREAM);
    if upstream.is_empty() {
        return t("tui:git.noUpstream");
    }
    let ahead = num(value, reply::AHEAD).to_string();
    let behind = num(value, reply::BEHIND).to_string();
    tf(
        "tui:git.tracking",
        &[
            ("upstream", upstream),
            ("ahead", &ahead),
            ("behind", &behind),
        ],
    )
}
