//! `/issues` 详情的画法：任务本身（标题、状态、说明、提问、待办状态、进度），再按有无列出回写、
//! 执行权限、派出记录、最近的历史四块。底边只列现在能做的操作。

use serde_json::Value;

use super::detail::{progress_line, Detail};
use super::list::{status_tone, IssuesPanel, STATUS_PREFIX};
use super::prompt::{pairs, prompt_footer, prompt_hints};
use super::{banner, colleague_menu_footer, SEP};
use crate::i18n::t;
use crate::protocol::issues::{detail as d, issue as i};
use crate::sync_panels::form::item_row;
use crate::sync_panels::{label_or_raw, s, Row, View};
use crate::theme::{Glyphs, Tone};

/// 说明最多显示几行。
const DESCRIPTION_LINES: usize = 8;
/// 历史显示最近几条。
const HISTORY_ROWS: usize = 5;
/// 几种取值的语言键前缀（没有的照原样显示）。
const WRITEBACK_STATE_PREFIX: &str = "tui:issues.writeback.state.";
const EXEC_CHOICE_PREFIX: &str = "tui:issues.execCap.choice.";
const OUTCOME_PREFIX: &str = "tui:issues.outcome.";

impl IssuesPanel {
    pub(super) fn detail_view(&self, detail: &Detail, g: &Glyphs) -> View {
        let rows = detail_rows(detail);
        let cursor = item_row(&rows, detail.cursor);
        let (footer, hints) = match &self.menu {
            Some(menu) => (
                colleague_menu_footer(menu),
                pairs(&[
                    ("1-9", "tui:issues.hint.pick"),
                    ("Esc", "tui:common.keys.cancel"),
                ]),
            ),
            None => (
                prompt_footer(&self.prompt).unwrap_or_default(),
                prompt_hints(&self.prompt).unwrap_or_else(|| self.detail_hints(detail, g)),
            ),
        };
        View {
            title: t("tui:issues.title"),
            tabs: Vec::new(),
            banner: banner(&self.error, None),
            rows,
            cursor,
            empty: t("tui:issues.loading"),
            footer,
            hints,
        }
    }

    /// 详情里可选的行数（上下移用）。
    pub(super) fn detail_rows_len(&self) -> usize {
        self.detail.as_ref().map_or(0, |detail| {
            detail_rows(detail)
                .iter()
                .filter(|row| !row.heading)
                .count()
        })
    }

    fn detail_hints(&self, detail: &Detail, g: &Glyphs) -> Vec<(String, String)> {
        let mut out = vec![(g.arrows_ud.to_owned(), "tui:common.keys.select".to_owned())];
        for op in detail.ops(self.collab) {
            let hint = if op == super::detail::Op::Private && private(detail) {
                "tui:issues.public"
            } else {
                op.hint()
            };
            out.push((key_label(op.key()), hint.to_owned()));
        }
        out.extend(pairs(&[
            ("Esc", "tui:issues.hint.back"),
            ("Q", "tui:common.keys.close"),
            ("F5", "tui:syncPanels.hint.reload"),
        ]));
        out
    }
}

/// 小写键写成大写字母，大写键写成 Shift+字母（同其余面板的写法）。
pub fn key_label(key: char) -> String {
    if key.is_ascii_uppercase() {
        format!("Shift+{key}")
    } else {
        key.to_ascii_uppercase().to_string()
    }
}

fn private(detail: &Detail) -> bool {
    detail.todo()[i::PRIVATE].as_bool() == Some(true)
}

/// 详情的全部行；任务还没拉到时为空。
pub fn detail_rows(detail: &Detail) -> Vec<Row> {
    let issue = detail.issue();
    if issue.is_null() {
        return Vec::new();
    }
    let status = s(issue, i::STATUS);
    let mut rows = vec![Row::item(
        s(issue, i::TITLE),
        label_or_raw(STATUS_PREFIX, status),
        status_tone(status),
    )];
    for line in s(issue, i::DESCRIPTION).lines().take(DESCRIPTION_LINES) {
        rows.push(Row::item(line, "", Tone::Muted));
    }
    if let Some(question) = issue[i::QUESTION].as_str().filter(|q| !q.is_empty()) {
        rows.push(Row::item(t("tui:issues.question"), question, Tone::Warning));
    }
    let todo = detail.todo();
    let flags: Vec<String> = [
        (i::DELETED, "tui:issues.state.deleted"),
        (i::PRIVATE, "tui:issues.state.private"),
        (i::READ_ONLY, "tui:issues.state.readOnly"),
    ]
    .iter()
    .filter(|(key, _)| todo[*key].as_bool() == Some(true))
    .map(|(_, label)| t(label))
    .collect();
    if !flags.is_empty() {
        rows.push(Row::item(
            t("tui:issues.state.title"),
            flags.join(SEP),
            Tone::Muted,
        ));
    }
    if let Some(line) = detail.progress.as_ref().and_then(progress_line) {
        rows.push(Row::item(t("tui:issues.progressTitle"), line, Tone::Accent));
    }
    writeback_rows(detail.writeback.as_ref(), &mut rows);
    exec_cap_rows(detail.exec_cap.as_ref(), &mut rows);
    records_rows(&detail.records, &mut rows);
    history_rows(detail.data.as_ref(), &mut rows);
    rows
}

fn writeback_rows(view: Option<&Value>, rows: &mut Vec<Row>) {
    let Some(view) = view.filter(|v| v[d::SUPPORTED].as_bool() == Some(true)) else {
        return;
    };
    rows.push(Row::heading(t("tui:issues.writeback.title")));
    let state = s(view, d::STATE);
    let shown = if state.is_empty() {
        t("tui:issues.writeback.none")
    } else {
        label_or_raw(WRITEBACK_STATE_PREFIX, state)
    };
    rows.push(Row::item(s(view, d::TARGET), shown, Tone::Strong));
    if let Some(body) = view[d::BODY].as_str().and_then(|b| b.lines().next()) {
        rows.push(Row::item(body, "", Tone::Muted));
    }
    if let Some(error) = view[d::LAST_ERROR].as_str().filter(|e| !e.is_empty()) {
        rows.push(Row::item(error, "", Tone::Danger));
    }
}

fn exec_cap_rows(cap: Option<&Value>, rows: &mut Vec<Row>) {
    let Some(cap) = cap.filter(|c| c[d::APPLICABLE].as_bool() == Some(true)) else {
        return;
    };
    rows.push(Row::heading(t("tui:issues.execCap.title")));
    let effective = label_or_raw(EXEC_CHOICE_PREFIX, s(cap, d::EFFECTIVE));
    let source = t(if cap[d::MANUAL].is_null() {
        "tui:issues.execCap.byDefault"
    } else {
        "tui:issues.execCap.byHand"
    });
    rows.push(Row::item(effective, source, Tone::Strong));
}

fn records_rows(records: &[Value], rows: &mut Vec<Row>) {
    if records.is_empty() {
        return;
    }
    rows.push(Row::heading(t("tui:issues.dispatchRecords")));
    for record in records {
        let outcome = label_or_raw(OUTCOME_PREFIX, s(record, d::OUTCOME));
        let at = crate::clock::updated(&record[d::DISPATCHED_AT]);
        let right = [outcome, at].join(SEP);
        rows.push(Row::item(
            s(record, d::ASSIGNEE_DISPLAY),
            right,
            Tone::Strong,
        ));
    }
}

fn history_rows(data: Option<&Value>, rows: &mut Vec<Row>) {
    let history = data
        .and_then(|data| data[i::HISTORY].as_array())
        .map(Vec::as_slice)
        .unwrap_or_default();
    if history.is_empty() {
        return;
    }
    rows.push(Row::heading(t("tui:issues.history")));
    for entry in history.iter().rev().take(HISTORY_ROWS) {
        let at = crate::clock::updated(&entry[i::AT]);
        rows.push(Row::item(s(entry, i::TEXT), at, Tone::Muted));
    }
}
