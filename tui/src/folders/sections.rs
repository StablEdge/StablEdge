//! `/threads` 按分组分段：每个有对话的分组一段（项目按列表里先出现的顺序，组按宿主的显示顺序），
//! 没分组的放最后。一个分组都没有时只有一段、不带段头，和以前的列表一样。

use ratatui::text::{Line, Span};
use serde_json::Value;

use super::model::Snapshot;
use crate::i18n::t;
use crate::theme::{Theme, Tone};

/// `threads.list` 行里的字段。
const ROW_ID: &str = "id";
const ROW_WORKSPACE: &str = "workspace_uuid";
/// 段头前的缩进（与序号列对齐）。
const HEAD_INDENT: &str = "  ";

/// 段头。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Head {
    Folder {
        name: String,
        pinned: bool,
        workspace_id: String,
    },
    /// 「未分组」：前面有分组段时才出现。
    Ungrouped,
}

/// 一段：段头和这段里的行（`threads.list` 应答里的下标，保持原来的先后）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Section {
    pub head: Option<Head>,
    pub rows: Vec<usize>,
}

fn field<'a>(row: &'a Value, key: &str) -> &'a str {
    row.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// 列表里出现过的项目 id，按第一次出现的顺序（拉分组快照用）。
pub fn workspaces_of(rows: &[Value]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for id in rows.iter().map(|row| field(row, ROW_WORKSPACE)) {
        if !id.is_empty() && !out.iter().any(|known| known == id) {
            out.push(id.to_owned());
        }
    }
    out
}

/// 分段。`snapshots` 按 [`workspaces_of`] 的顺序给；拉不到的项目不给，它的对话都算未分组。
pub fn sections(rows: &[Value], snapshots: &[Snapshot]) -> Vec<Section> {
    let mut used = vec![false; rows.len()];
    let mut out = Vec::new();
    for snapshot in snapshots {
        for folder in &snapshot.folders {
            let members: Vec<usize> = rows
                .iter()
                .enumerate()
                .filter(|(i, row)| {
                    !used[*i]
                        && field(row, ROW_WORKSPACE) == snapshot.workspace_id
                        && snapshot.folder_of(field(row, ROW_ID)) == Some(folder.id.as_str())
                })
                .map(|(i, _)| i)
                .collect();
            if members.is_empty() {
                continue;
            }
            for i in &members {
                used[*i] = true;
            }
            out.push(Section {
                head: Some(Head::Folder {
                    name: folder.name.clone(),
                    pinned: folder.pinned,
                    workspace_id: snapshot.workspace_id.clone(),
                }),
                rows: members,
            });
        }
    }
    let rest: Vec<usize> = (0..rows.len()).filter(|i| !used[*i]).collect();
    if !rest.is_empty() {
        let head = (!out.is_empty()).then_some(Head::Ungrouped);
        out.push(Section { head, rows: rest });
    }
    out
}

/// 段头那一行；`project` 是分组所在项目的名字（查不到时不写）。
pub fn section_line(theme: Theme, head: &Head, project: Option<String>) -> Line<'static> {
    let glyphs = theme.glyphs();
    let mut spans = vec![Span::raw(format!("{HEAD_INDENT}{} ", glyphs.expand))];
    match head {
        Head::Folder { name, pinned, .. } => {
            spans.push(Span::styled(name.clone(), theme.bold(Tone::Strong)));
            if *pinned {
                spans.push(Span::styled(
                    format!(" {}", t("tui:folders.pinnedMark")),
                    theme.fg(Tone::Accent),
                ));
            }
            if let Some(project) = project {
                spans.push(Span::styled(format!("  @{project}"), theme.fg(Tone::Tool)));
            }
        }
        Head::Ungrouped => {
            spans.push(Span::styled(
                t("tui:folders.ungrouped"),
                theme.bold(Tone::Subtle),
            ));
        }
    }
    Line::from(spans)
}
