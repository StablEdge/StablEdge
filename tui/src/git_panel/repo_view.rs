//! `/git` 面板一帧画什么：页签、分支与上游一行、各页签的行（[`super::repo_rows`]）、确认与输入、按键说明。

use super::repo::{Ask, GitPanel, Tab};
use super::repo_rows::tracking_text;
use crate::i18n::{t, tf};
use crate::protocol::git::reply;
use crate::sync_panels::form::{confirm_hints, error_banner, form_hints, item_row, tail_hints};
use crate::sync_panels::{s, Row, View};
use crate::theme::{Glyphs, Tone};

impl GitPanel {
    /// 页签上方那一行：出错说明，或分支、上游、领先落后、是否在合并。
    fn banner(&self) -> Option<(String, Tone)> {
        if self.error.is_some() {
            return error_banner(&self.error);
        }
        if self.status.is_null() {
            return None;
        }
        if self.status[reply::IS_REPO].as_bool() != Some(true) {
            let reason = s(&self.status, reply::UNAVAILABLE_REASON);
            let text = if reason.is_empty() {
                t("tui:git.notRepo")
            } else {
                reason.to_owned()
            };
            return Some((text, Tone::Warning));
        }
        let mut text = tf(
            "tui:git.summary",
            &[
                ("branch", s(&self.status, reply::BRANCH)),
                ("tracking", &tracking_text(&self.status[reply::TRACKING])),
            ],
        );
        if self.merging() {
            text = format!("{text} · {}", t("tui:git.merging"));
        }
        Some((
            text,
            if self.merging() {
                Tone::Warning
            } else {
                Tone::Muted
            },
        ))
    }

    fn footer(&self) -> Vec<(String, Tone)> {
        if let Some(pending) = &self.pending {
            return pending.footer();
        }
        let Some((ask, form)) = &self.form else {
            return Vec::new();
        };
        let mut out = form.footer();
        if *ask == Ask::Commit {
            out.push((t("tui:git.suggestHint"), Tone::Subtle));
        }
        out
    }

    fn hints(&self) -> Vec<(String, String)> {
        if self.pending.is_some() {
            return confirm_hints();
        }
        if self.form.is_some() {
            return form_hints();
        }
        let keys: &[(&str, &str)] = match self.tab {
            Tab::Changes => &[
                ("Space", "tui:git.hint.pick"),
                ("c", "tui:git.hint.commit"),
                ("f / u", "tui:git.hint.sync"),
                ("p / P", "tui:git.hint.push"),
                ("r / a", "tui:git.hint.merge"),
                ("A", "tui:git.hint.assist"),
            ],
            Tab::Branches => &[
                ("Enter / s", "tui:git.hint.switch"),
                ("n", "tui:git.hint.newBranch"),
                ("m", "tui:git.hint.mergeBranch"),
                ("w", "tui:git.hint.worktree"),
            ],
            Tab::Remotes => &[
                ("n", "tui:git.hint.remoteAdd"),
                ("a / d", "tui:git.hint.pushUrl"),
                ("p", "tui:git.hint.push"),
            ],
            Tab::Worktrees => &[("b / u", "tui:git.hint.bind"), ("d", "tui:git.hint.close")],
        };
        let mut out: Vec<(String, String)> = keys
            .iter()
            .map(|(k, d)| ((*k).to_owned(), (*d).to_owned()))
            .collect();
        out.push(("Tab".to_owned(), "tui:syncPanels.hint.tab".to_owned()));
        if self.setup.roots.len() > 1 {
            out.push(("g".to_owned(), "tui:git.hint.root".to_owned()));
        }
        out.extend(tail_hints());
        out
    }

    pub fn view(&self, _g: &Glyphs) -> View {
        let entries = self.entries();
        let tabs = self
            .tabs()
            .into_iter()
            .map(|tab| (t(tab_key(tab)), tab == self.tab))
            .collect();
        let rows: Vec<Row> = entries.into_iter().map(|(row, _)| row).collect();
        let cursor = item_row(&rows, self.cursor);
        View {
            title: tf("tui:git.panelTitle", &[("root", self.root())]),
            tabs,
            banner: self.banner(),
            rows,
            cursor,
            empty: t(empty_key(self.tab)),
            footer: self.footer(),
            hints: self.hints(),
        }
    }
}

fn tab_key(tab: Tab) -> &'static str {
    match tab {
        Tab::Changes => "tui:git.tab.changes",
        Tab::Branches => "tui:git.tab.branches",
        Tab::Remotes => "tui:git.tab.remotes",
        Tab::Worktrees => "tui:git.tab.worktrees",
    }
}

fn empty_key(tab: Tab) -> &'static str {
    match tab {
        Tab::Changes => "tui:git.empty.changes",
        Tab::Branches => "tui:git.empty.branches",
        Tab::Remotes => "tui:git.empty.remotes",
        Tab::Worktrees => "tui:git.empty.worktrees",
    }
}
