//! 管理面板不在列表上时画什么：二次确认、只读文字、工具、专用密钥、MCP 表单、D3 初始化、
//! 插件包路径、「浏览器」页签（列表与外框在 `manage_panel.rs`，浏览器页签在 `manage_browser_view.rs`）。

use ratatui::text::{Line, Span};

use super::manage_panel::tab_line;
use super::mobile_panel::{note, para};
use super::spread;
use crate::i18n::{t, tf};
use crate::manage::{confirm_name, secret_label, Confirm, McpForm, SecretsView, View, FIELDS};
use crate::manage::{ManagePanel, F_TRANSPORT};
use crate::protocol::manage::Tool;
use crate::text::{truncate, width};
use crate::theme::{Theme, Tone};
use crate::ui::fill;

/// 文字行缩进。
pub(super) const PAD: &str = "  ";
/// 表单栏名一栏多宽（显示格数）。
pub(super) const LABEL_COL: usize = 14;
/// 指纹只露前面这么多字（全长对人没用）。
const FINGERPRINT_SHOWN: usize = 16;

pub(super) fn heading(theme: &Theme, text: String) -> Line<'static> {
    Line::from(vec![
        Span::raw(PAD),
        Span::styled(text, theme.bold(Tone::Strong)),
    ])
}

/// 一行可选的条目：光标所在行前面加竖条并整行高亮。
pub(super) fn row(
    theme: &Theme,
    here: bool,
    left: Vec<Span<'static>>,
    right: Vec<Span<'static>>,
    w: usize,
) -> Line<'static> {
    let g = theme.glyphs();
    let mut spans = vec![Span::styled(
        if here { g.bar } else { " " },
        theme.fg(Tone::Accent),
    )];
    spans.push(Span::raw(" "));
    spans.extend(left);
    let line = spread(spans, right, w);
    if here {
        fill(line, w, theme.selected())
    } else {
        line
    }
}

pub(super) fn yes_no(theme: &Theme) -> Line<'static> {
    Line::from(vec![
        Span::raw(PAD.repeat(2)),
        Span::styled("Enter / Y ", theme.bold(Tone::Danger)),
        Span::styled(t("tui:manage.confirm.yes"), theme.fg(Tone::Danger)),
        Span::raw("   "),
        Span::styled("Esc ", theme.bold(Tone::Muted)),
        Span::styled(t("tui:manage.confirm.no"), theme.fg(Tone::Subtle)),
    ])
}

/// 子视图的各行和光标所在行（列表视图返回 `None`）。
pub(super) fn view_lines(
    theme: &Theme,
    panel: &ManagePanel,
    w: usize,
) -> Option<(Vec<Line<'static>>, usize)> {
    let mut lines = vec![Line::default()];
    let mut focus = 0;
    match &panel.view {
        View::List => return None,
        View::Confirm(confirm) => confirm_lines(theme, confirm, w, &mut lines),
        View::Text {
            title,
            lines: text,
            scroll,
        } => {
            lines.push(heading(theme, title.clone()));
            lines.push(Line::default());
            for line in text.iter().skip(*scroll) {
                lines.extend(note(theme, line, Tone::Strong, w));
            }
        }
        View::Tools {
            name,
            tools,
            cursor,
            ..
        } => {
            lines.push(heading(
                theme,
                tf("tui:manage.tools.title", &[("name", name)]),
            ));
            if tools.is_empty() {
                lines.extend(note(theme, &t("tui:manage.tools.empty"), Tone::Subtle, w));
            }
            for (i, tool) in tools.iter().enumerate() {
                lines.push(tool_line(theme, tool, i == *cursor, w));
                if i == *cursor {
                    focus = lines.len() - 1;
                }
            }
        }
        View::Secrets(view) => focus = secrets_lines(theme, view, w, &mut lines),
        View::Form(form) => focus = form_lines(theme, form, w, &mut lines),
        View::Setup {
            name, command_line, ..
        } => {
            lines.push(heading(theme, tf("tui:cli.setup.title", &[("name", name)])));
            lines.extend(note(theme, &t("tui:cli.setup.hint"), Tone::Muted, w));
            lines.push(Line::default());
            lines.push(Line::from(vec![
                Span::raw(PAD.repeat(2)),
                Span::styled(command_line.clone(), theme.bold(Tone::Accent)),
            ]));
            lines.push(Line::default());
            lines.extend(note(theme, &t("tui:cli.setup.continue"), Tone::Subtle, w));
        }
        View::Browser(view) => {
            lines = vec![tab_line(theme, panel), Line::default()];
            focus = super::manage_browser_view::lines(theme, view, w, &mut lines);
        }
        View::InstallPath(path) => {
            lines.push(heading(theme, t("tui:manage.install.title")));
            lines.push(row(
                theme,
                true,
                vec![Span::styled(path.clone(), theme.fg(Tone::Strong))],
                Vec::new(),
                w,
            ));
            focus = lines.len() - 1;
            lines.extend(note(theme, &t("tui:manage.install.hint"), Tone::Subtle, w));
        }
    }
    Some((lines, focus))
}

/// 删除：问一句。信任：命令（或地址）、风险提示、指纹开头，再问一句。
fn confirm_lines(theme: &Theme, confirm: &Confirm, w: usize, lines: &mut Vec<Line<'static>>) {
    let name = confirm_name(confirm);
    match confirm {
        Confirm::Delete { .. } => {
            lines.push(heading(
                theme,
                tf("tui:manage.confirm.delete", &[("name", name)]),
            ));
            lines.extend(note(
                theme,
                &t("tui:manage.confirm.deleteBody"),
                Tone::Muted,
                w,
            ));
        }
        Confirm::Trust {
            fingerprint,
            command,
            dangers,
            ..
        } => {
            lines.push(heading(
                theme,
                tf("tui:manage.confirm.trust", &[("name", name)]),
            ));
            lines.extend(note(
                theme,
                &t("tui:manage.confirm.command"),
                Tone::Muted,
                w,
            ));
            lines.extend(note(theme, command, Tone::Strong, w));
            let warn = theme.glyphs().warn;
            for danger in dangers {
                lines.extend(note(theme, &format!("{warn} {danger}"), Tone::Warning, w));
            }
            let shown = truncate(fingerprint, FINGERPRINT_SHOWN);
            let text = tf("tui:manage.confirm.fingerprint", &[("fingerprint", &shown)]);
            lines.extend(note(theme, &text, Tone::Subtle, w));
        }
    }
    lines.push(Line::default());
    lines.push(yes_no(theme));
}

fn tool_line(theme: &Theme, tool: &Tool, here: bool, w: usize) -> Line<'static> {
    let g = theme.glyphs();
    let mark = if tool.enabled {
        g.check_on
    } else {
        g.check_off
    };
    let mut left = vec![
        Span::styled(mark, theme.fg(Tone::Accent)),
        Span::raw(" "),
        Span::styled(tool.name.clone(), theme.bold(Tone::Strong)),
    ];
    if !tool.title.is_empty() && tool.title != tool.name {
        left.push(Span::styled(
            format!("  {}", tool.title),
            theme.fg(Tone::Muted),
        ));
    }
    let right = if tool.pending {
        let text = format!(" {} ", t("tui:manage.tools.pending"));
        vec![Span::styled(
            text,
            theme.badge(Tone::Warning, Tone::OnAccent),
        )]
    } else {
        Vec::new()
    };
    row(theme, here, left, right, w)
}

fn secrets_lines(
    theme: &Theme,
    view: &SecretsView,
    w: usize,
    lines: &mut Vec<Line<'static>>,
) -> usize {
    let title = tf("tui:manage.secrets.title", &[("name", &view.name)]);
    lines.push(heading(theme, title));
    lines.extend(note(theme, &t("tui:manage.secrets.hint"), Tone::Subtle, w));
    if view.secrets.is_empty() {
        lines.extend(note(theme, &t("tui:manage.secrets.empty"), Tone::Subtle, w));
    }
    let mut focus = 0;
    for (i, secret) in view.secrets.iter().enumerate() {
        let here = i == view.cursor;
        let (state, tone) = if secret.set {
            ("tui:manage.secrets.set", Tone::Success)
        } else {
            ("tui:manage.secrets.unset", Tone::Subtle)
        };
        let left = vec![Span::styled(
            secret_label(secret).to_owned(),
            theme.bold(Tone::Strong),
        )];
        let right = vec![Span::styled(format!("{} ", t(state)), theme.fg(tone))];
        lines.push(row(theme, here, left, right, w));
        if here {
            if let Some(input) = &view.input {
                // 只显示圆点，个数跟着输入走（不露值）。
                let dots = theme.glyphs().dot.repeat(input.chars().count());
                let text = format!("{} {dots}", t("tui:manage.secrets.input"));
                lines.extend(note(theme, &text, Tone::Accent, w));
            }
            if view.confirm_delete {
                let text = tf(
                    "tui:manage.secrets.confirmDelete",
                    &[("name", secret_label(secret))],
                );
                lines.extend(note(theme, &text, Tone::Warning, w));
                lines.push(yes_no(theme));
            }
            focus = lines.len() - 1;
        }
    }
    focus
}

fn form_lines(theme: &Theme, form: &McpForm, w: usize, lines: &mut Vec<Line<'static>>) -> usize {
    let title = if form.server.is_some() {
        "tui:manage.form.titleEdit"
    } else {
        "tui:manage.form.titleNew"
    };
    lines.push(heading(theme, t(title)));
    lines.push(Line::default());
    let arrows = theme.glyphs().arrows_lr;
    let mut focus = 0;
    for field in form.visible() {
        let here = field == form.field;
        let label = t(FIELDS[field].1);
        let pad = " ".repeat(LABEL_COL.saturating_sub(width(&label)).max(1));
        let value = if field == F_TRANSPORT {
            format!("{arrows} {}", form.values[field])
        } else {
            form.values[field].clone()
        };
        let left = vec![
            Span::styled(format!("{label}{pad}"), theme.fg(Tone::Muted)),
            Span::styled(value, theme.fg(Tone::Strong)),
        ];
        lines.push(row(theme, here, left, Vec::new(), w));
        if here {
            focus = lines.len() - 1;
        }
    }
    lines.push(Line::default());
    lines.extend(note(theme, &t("tui:manage.form.hint"), Tone::Subtle, w));
    if let Some(error) = &form.error {
        lines.extend(para(theme, &format!("{PAD}{error}"), Tone::Danger, w));
    }
    focus
}
