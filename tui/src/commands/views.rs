//! 只列出东西的几条命令：`/threads`、`/workspaces`、`/changes`（从 `commands.rs` 拆出）。

use ratatui::text::{Line, Span};
use serde_json::{json, Value};

use super::{s, DEFAULT_LIST};
use crate::app::{App, ThreadRef};
use crate::folders::sections::{section_line, sections, Head};
use crate::protocol::methods;
use crate::text::{one_line, width};
use crate::theme::Tone;
use crate::transcript::{change_of, Block};

/// 对话列表的标题列、项目列宽（显示格数，稿 02）。
const TITLE_COL: usize = 50;
const PROJECT_COL: usize = 16;

/// 右侧补空格到 `cols` 格（CJK 算 2 格）。
fn pad(text: &str, cols: usize) -> String {
    format!("{text}{}", " ".repeat(cols.saturating_sub(width(text))))
}

impl App {
    pub(super) fn list_threads(&mut self, args: &str) {
        let limit = args.parse::<u64>().unwrap_or(DEFAULT_LIST);
        self.sync.list_limit = Some(limit);
        let rows = match self.call(methods::THREADS_LIST, json!({ "limit": limit })) {
            Ok(Value::Array(rows)) => rows,
            Ok(_) => Vec::new(),
            Err(error) => return self.fail(&error),
        };
        if rows.is_empty() {
            return self.notice(t!("tui:chat.threads.empty"));
        }
        let t = self.theme;
        let mut lines = vec![
            Line::from(Span::styled(
                t!("tui:chat.threads.heading", count = rows.len()),
                t.bold(Tone::Strong),
            )),
            Line::from(Span::styled(
                format!(
                    "{:5}{}{}{}",
                    "",
                    pad(&t!("tui:chat.threads.colTitle"), TITLE_COL),
                    pad(&t!("tui:common.projects"), PROJECT_COL),
                    t!("tui:chat.threads.colUpdated")
                ),
                t.fg(Tone::Subtle),
            )),
        ];
        self.listed.clear();
        // 按分组分段（宿主有分组能力时）；序号和 `/use` 跟着显示顺序走。
        let snapshots = self.folder_snapshots(&rows);
        for section in sections(&rows, &snapshots) {
            if let Some(head) = &section.head {
                let project = match head {
                    Head::Folder { workspace_id, .. } => self.workspace_name(workspace_id),
                    Head::Ungrouped => None,
                };
                lines.push(section_line(t, head, project));
            }
            for row in section.rows.iter().map(|i| &rows[*i]) {
                lines.push(self.thread_row(row));
            }
        }
        self.lines(lines);
    }

    /// 对话列表的一行，并记进 `listed`（序号是它在 `listed` 里的位置）。
    fn thread_row(&mut self, row: &Value) -> Line<'static> {
        let t = self.theme;
        let workspace = row
            .get("workspace_uuid")
            .and_then(Value::as_str)
            .and_then(|u| self.workspace_name(u));
        let title = match s(row, "title") {
            "" => t!("tui:chat.threads.untitled"),
            named => named.to_owned(),
        };
        let project = match &workspace {
            Some(ws) => Span::styled(pad(&format!("@{ws}"), PROJECT_COL), t.fg(Tone::Tool)),
            None => Span::styled(
                pad(&t!("tui:chat.threads.noProject"), PROJECT_COL),
                t.fg(Tone::Subtle),
            ),
        };
        let when = if row.get("busy").and_then(Value::as_bool) == Some(true) {
            Span::styled(t!("tui:common.running"), t.fg(Tone::Accent))
        } else {
            let at = row.get("updated_at").unwrap_or(&Value::Null);
            Span::styled(crate::clock::updated(at), t.fg(Tone::Subtle))
        };
        self.listed.push(ThreadRef {
            id: s(row, "id").to_owned(),
            title: s(row, "title").to_owned(),
            workspace,
        });
        Line::from(vec![
            Span::styled(format!("{:>3}  ", self.listed.len()), t.fg(Tone::Accent)),
            Span::styled(
                pad(&one_line(&title, TITLE_COL - 2), TITLE_COL),
                t.fg(Tone::Strong),
            ),
            project,
            when,
        ])
    }

    pub(super) fn list_workspaces(&mut self) {
        self.refresh_workspaces();
        let t = self.theme;
        let heading = Span::styled(t!("tui:common.projects"), t.bold(Tone::Strong));
        let mut lines = vec![Line::from(heading)];
        match self.call(methods::WORKSPACES_LIST, json!({})) {
            Ok(Value::Array(rows)) => lines.extend(rows.iter().map(|row| {
                Line::from(vec![
                    Span::styled(format!("@{}  ", s(row, "name")), t.fg(Tone::Tool)),
                    Span::styled(s(row, "path").to_owned(), t.fg(Tone::Subtle)),
                ])
            })),
            Ok(_) => {}
            Err(error) => return self.fail(&error),
        }
        self.lines(lines);
    }

    pub(super) fn changes(&mut self) {
        let Some(thread_id) = self.thread.as_ref().map(|t| t.id.clone()) else {
            return self.flash(t!("tui:chat.noThread"));
        };
        match self.call(methods::CHANGES_LIST, json!({ "thread_id": thread_id })) {
            Ok(Value::Array(items)) if !items.is_empty() => self.transcript.push(Block::Changes {
                heading: t!("tui:chat.threadChanged", count = items.len()),
                items: items.iter().map(change_of).collect(),
            }),
            Ok(_) => self.notice(t!("tui:chat.noChanges")),
            Err(error) => self.fail(&error),
        }
    }
}
