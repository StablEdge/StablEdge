//! `/branches` 的画法：分支行、子代理行、补丁行和底部提示。

use serde_json::Value;

use super::branches::{BranchesPanel, Tab, Worker};
use crate::i18n::{t, tf};
use crate::protocol::git::reply;
use crate::sync_panels::form::{confirm_hints, error_banner, form_hints, item_row, tail_hints};
use crate::sync_panels::{label_or_raw, s, Row, View};
use crate::theme::{Glyphs, Tone};

/// 补丁里新增 / 删除行的开头。
const ADDED: char = '+';
const REMOVED: char = '-';

impl BranchesPanel {
    pub fn view(&self, _g: &Glyphs) -> View {
        let (rows, empty): (Vec<Row>, String) = match (&self.diff, self.tab) {
            (Some(lines), _) => (
                lines.iter().map(|line| diff_row(line)).collect(),
                String::new(),
            ),
            (None, Tab::Branches) => (
                self.branches().iter().map(branch_row).collect(),
                t("tui:subagentBranches.empty"),
            ),
            (None, Tab::Reports) => (
                self.workers.iter().map(worker_row).collect(),
                t("tui:subagentBranches.noWorkers"),
            ),
        };
        let tabs = if self.report_on && self.diff.is_none() {
            vec![
                (
                    t("tui:subagentBranches.tab.branches"),
                    self.tab == Tab::Branches,
                ),
                (
                    t("tui:subagentBranches.tab.reports"),
                    self.tab == Tab::Reports,
                ),
            ]
        } else {
            Vec::new()
        };
        let footer = match (&self.pending, &self.form) {
            (Some(pending), _) => pending.footer(),
            (None, Some((_, form))) => form.footer(),
            (None, None) => Vec::new(),
        };
        View {
            title: t("tui:subagentBranches.title"),
            tabs,
            banner: error_banner(&self.error),
            cursor: item_row(&rows, self.cursor),
            rows,
            empty,
            footer,
            hints: self.hints(),
        }
    }

    fn hints(&self) -> Vec<(String, String)> {
        if self.pending.is_some() {
            return confirm_hints();
        }
        if self.form.is_some() {
            return form_hints();
        }
        let keys: &[(&str, &str)] = match (&self.diff, self.tab) {
            (Some(_), _) => &[("Esc", "tui:subagentBranches.hint.back")],
            (None, Tab::Reports) => &[("Enter", "tui:subagentBranches.hint.save")],
            (None, Tab::Branches) => &[
                ("Enter", "tui:subagentBranches.hint.diff"),
                ("m / S", "tui:subagentBranches.hint.merge"),
                ("d", "tui:subagentBranches.hint.delete"),
                ("a", "tui:subagentBranches.hint.apply"),
            ],
        };
        let mut out: Vec<(String, String)> = keys
            .iter()
            .map(|(k, d)| ((*k).to_owned(), (*d).to_owned()))
            .collect();
        if self.diff.is_none() {
            if self.report_on {
                out.push(("Tab".to_owned(), "tui:syncPanels.hint.tab".to_owned()));
            }
            out.extend(tail_hints());
        }
        out
    }
}

fn branch_row(branch: &Value) -> Row {
    let kind = label_or_raw("tui:subagentBranches.kind.", s(branch, reply::KIND));
    let state = label_or_raw("tui:subagentBranches.state.", s(branch, reply::STATE));
    let commits = branch[reply::COMMITS]
        .as_u64()
        .unwrap_or_default()
        .to_string();
    let right = tf(
        "tui:subagentBranches.row",
        &[
            ("state", &state),
            ("commits", &commits),
            ("stat", s(branch, reply::DIFF_STAT)),
        ],
    );
    Row::item(
        format!("{} · {kind}", s(branch, reply::NAME)),
        right,
        Tone::Strong,
    )
}

fn worker_row(worker: &Worker) -> Row {
    Row::item(worker.name.clone(), worker.task.clone(), Tone::Strong)
}

fn diff_row(line: &str) -> Row {
    let tone = match line.chars().next() {
        Some(ADDED) => Tone::Success,
        Some(REMOVED) => Tone::Danger,
        _ => Tone::Muted,
    };
    Row::item(line, "", tone)
}
