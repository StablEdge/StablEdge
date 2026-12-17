//! 本组命令列出来的东西怎么排：项目、对话（搜索、已归档）、SSH 主机、远端目录、联调组候选与成员、重定位预览。
//! 只拼行，不调宿主。

use ratatui::text::{Line, Span};
use serde_json::Value;

use super::args::text;
use crate::protocol::projects::{kinds, params, plan};
use crate::text::one_line;
use crate::theme::{Theme, Tone};

/// 对话标题、片段最多显示多少格。
const TITLE_MAX: usize = 48;
const SNIPPET_MAX: usize = 72;
/// 序号列的宽度。
const INDEX_WIDTH: usize = 3;
/// 一项里几段之间的分隔。
const GAP: &str = "  ";

fn heading(t: Theme, text: String) -> Line<'static> {
    Line::from(Span::styled(text, t.bold(Tone::Strong)))
}

fn index(t: Theme, i: usize) -> Span<'static> {
    Span::styled(format!("{:>INDEX_WIDTH$}{GAP}", i + 1), t.fg(Tone::Accent))
}

fn subtle(t: Theme, text: String) -> Span<'static> {
    Span::styled(text, t.fg(Tone::Subtle))
}

fn has(v: &Value, key: &str) -> bool {
    v.get(key).is_some_and(|value| !value.is_null())
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool) == Some(true)
}

fn count(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

/// 对话标题：空的写「未命名」。
pub(super) fn title_of(row: &Value) -> String {
    match text(row, "title") {
        "" => t!("tui:chat.threads.untitled"),
        named => one_line(named, TITLE_MAX),
    }
}

/// `/project`：编号的项目表（含已归档的，标出来），序号就是 `/project … <序号>` 用的。
pub(super) fn project_lines(t: Theme, rows: &[Value]) -> Vec<Line<'static>> {
    let mut lines = vec![heading(
        t,
        t!("tui:projects.list.heading", count = rows.len()),
    )];
    for (i, row) in rows.iter().enumerate() {
        let mut tags = Vec::new();
        if flag(row, "is_pinned") {
            tags.push(t!("tui:projects.tag.pinned"));
        }
        match text(row, "kind") {
            kinds::SSH => tags.push(t!("tui:projects.tag.ssh")),
            kinds::COMPOSITE => tags.push(t!("tui:projects.tag.composite")),
            _ => {}
        }
        if has(row, "archived_at") {
            tags.push(t!("tui:projects.tag.archived"));
        }
        let mut spans = vec![
            index(t, i),
            Span::styled(format!("@{}", text(row, params::NAME)), t.fg(Tone::Tool)),
        ];
        if !tags.is_empty() {
            spans.push(Span::styled(
                format!("{GAP}[{}]", tags.join(", ")),
                t.fg(Tone::Warning),
            ));
        }
        spans.push(subtle(t, format!("{GAP}{}", text(row, params::PATH))));
        lines.push(Line::from(spans));
    }
    lines.push(Line::from(subtle(t, t!("tui:projects.list.hint"))));
    lines
}

/// 一行对话：序号、标题、所属项目、尾巴（片段或时间）。
pub(super) fn thread_line(
    t: Theme,
    i: usize,
    row: &Value,
    project: Option<&str>,
    tail: String,
) -> Line<'static> {
    let mut spans = vec![index(t, i), Span::styled(title_of(row), t.fg(Tone::Strong))];
    if let Some(project) = project {
        spans.push(Span::styled(format!("{GAP}@{project}"), t.fg(Tone::Tool)));
    }
    if has(row, "archived_at") {
        spans.push(Span::styled(
            format!("{GAP}[{}]", t!("tui:projects.tag.archived")),
            t.fg(Tone::Warning),
        ));
    }
    if !tail.is_empty() {
        spans.push(subtle(t, format!("{GAP}{}", one_line(&tail, SNIPPET_MAX))));
    }
    Line::from(spans)
}

pub(super) fn heading_line(t: Theme, text: String) -> Line<'static> {
    heading(t, text)
}

pub(super) fn hint_line(t: Theme, text: String) -> Line<'static> {
    Line::from(subtle(t, text))
}

/// `/ssh`：编号的主机表；凭据宿主永不回传，只标有没有。
pub(super) fn host_lines(t: Theme, hosts: &[Value]) -> Vec<Line<'static>> {
    let mut lines = vec![heading(
        t,
        t!("tui:projects.ssh.heading", count = hosts.len()),
    )];
    for (i, host) in hosts.iter().enumerate() {
        let target = format!(
            "{}@{}:{}",
            text(host, "username"),
            text(host, "host"),
            count(host, "port")
        );
        let auth = if flag(host, "has_secret") {
            t!(
                "tui:projects.ssh.secretSaved",
                method = text(host, "auth_method")
            )
        } else {
            text(host, "auth_method").to_owned()
        };
        lines.push(Line::from(vec![
            index(t, i),
            Span::styled(text(host, params::NAME).to_owned(), t.fg(Tone::Tool)),
            Span::styled(format!("{GAP}{target}"), t.fg(Tone::Strong)),
            subtle(t, format!("{GAP}{auth}")),
        ]));
    }
    lines.push(hint_line(t, t!("tui:projects.ssh.hint")));
    lines
}

/// `/ssh ls`：远端目录，目录在前（宿主已排好）。
pub(super) fn dir_lines(t: Theme, reply: &Value) -> Vec<Line<'static>> {
    let mut lines = vec![heading(t, text(reply, params::PATH).to_owned())];
    let empty = Vec::new();
    let entries = reply
        .get(crate::protocol::projects::fields::ENTRIES)
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    for entry in entries {
        let name = text(entry, params::NAME);
        let shown = if flag(entry, "is_dir") {
            Span::styled(format!("{name}/"), t.fg(Tone::Tool))
        } else {
            subtle(t, name.to_owned())
        };
        lines.push(Line::from(vec![Span::raw(GAP), shown]));
    }
    if entries.is_empty() {
        lines.push(hint_line(t, t!("tui:projects.ssh.dirEmpty")));
    }
    lines
}

/// 转联调组的候选：每项的 `id` 是相对项目根的路径，`--members` 用它。
pub(super) fn candidate_lines(t: Theme, reply: &Value, candidates: &[Value]) -> Vec<Line<'static>> {
    let mut lines = vec![heading(
        t,
        t!(
            "tui:projects.convert.heading",
            min = count(reply, "min"),
            max = count(reply, "max")
        ),
    )];
    for (i, candidate) in candidates.iter().enumerate() {
        let mut spans = vec![
            index(t, i),
            Span::styled(
                text(candidate, params::MEMBER_ID).to_owned(),
                t.fg(Tone::Tool),
            ),
            subtle(t, format!("{GAP}{}", text(candidate, params::NAME))),
        ];
        if flag(candidate, "already_registered") {
            spans.push(subtle(
                t,
                format!("{GAP}{}", t!("tui:projects.convert.registered")),
            ));
        }
        lines.push(Line::from(spans));
    }
    lines
}

/// 联调组成员，按组内顺序。
pub(super) fn member_lines(t: Theme, members: &[Value]) -> Vec<Line<'static>> {
    let mut lines = vec![heading(
        t,
        t!("tui:projects.members.heading", count = members.len()),
    )];
    for (i, member) in members.iter().enumerate() {
        let mut spans = vec![
            index(t, i),
            Span::styled(format!("@{}", text(member, params::NAME)), t.fg(Tone::Tool)),
            subtle(t, format!("{GAP}{}", text(member, params::PATH))),
        ];
        let role = text(member, "role_description");
        if !role.is_empty() {
            spans.push(Span::styled(format!("{GAP}{role}"), t.fg(Tone::Strong)));
        }
        lines.push(Line::from(spans));
    }
    lines.push(hint_line(t, t!("tui:projects.members.hint")));
    lines
}

/// 重定位预览：新目录、会跟过去的对话、提醒。
pub(super) fn plan_lines(t: Theme, plan_value: &Value) -> Vec<Line<'static>> {
    let mut lines = vec![heading(
        t,
        t!(
            "tui:projects.relocate.preview",
            path = text(plan_value, plan::CANONICAL_PATH),
            bound = count(plan_value, plan::BOUND_THREADS),
            orphan = count(plan_value, plan::ORPHAN_THREADS)
        ),
    )];
    let empty = Vec::new();
    let warnings = plan_value
        .get(plan::WARNINGS)
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    for warning in warnings.iter().filter_map(Value::as_str) {
        lines.push(Line::from(Span::styled(
            format!("{GAP}{warning}"),
            t.fg(Tone::Warning),
        )));
    }
    if plan_value
        .get(plan::TARGET)
        .is_some_and(|target| has(target, plan::ARCHIVED_AT))
    {
        lines.push(hint_line(t, t!("tui:projects.relocate.archivedHint")));
    }
    lines
}

/// 多行文字原样列出（诊断信息）。
pub(super) fn text_lines(t: Theme, body: &str) -> Vec<Line<'static>> {
    body.lines()
        .map(|line| Line::from(subtle(t, line.to_owned())))
        .collect()
}
