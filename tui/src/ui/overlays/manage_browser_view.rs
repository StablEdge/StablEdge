//! `/manage` 「浏览器」页签画什么（按键在 `manage/browser.rs`）：保管箱（账号行带已验证 / 未验证、
//! 新增一行），Agent 浏览器的登录方式单选、清空记住的站点选择、浏览引擎和活动会话数；
//! 新增 / 编辑表单（密码只画圆点，个数跟着走）；删除、清空前的确认。

use ratatui::text::{Line, Span};

use super::manage_views::{heading, row, yes_no, LABEL_COL, PAD};
use super::mobile_panel::{note, para};
use crate::i18n::{t, tf};
use crate::manage::browser::{BrowserRow, BrowserView, CredentialForm, Owner, Section, Sub};
use crate::manage::browser::{FIELD_DOMAIN, FIELD_PASSWORD, FIELD_USERNAME};
use crate::protocol::browser::{AgentSettings, Credential, BACKENDS};
use crate::text::width;
use crate::theme::{Theme, Tone};

/// 本页签语言键的前缀。
const KEY: &str = "tui:manage.browser.";
/// 网站和用户名之间。
const SEP: &str = " · ";

fn key(name: &str) -> String {
    format!("{KEY}{name}")
}

fn owner_key(owner: Owner, user: &str, agent: &str) -> String {
    key(match owner {
        Owner::User => user,
        Owner::Agent => agent,
    })
}

/// 底边的按键说明（随子视图换）。
pub(super) fn hints(theme: &Theme, view: &BrowserView) -> Vec<(String, String)> {
    let g = theme.glyphs();
    let pair = |k: &str, d: &str| (k.to_owned(), t(d));
    match &view.sub {
        Sub::Form(_) => vec![
            pair("Tab", "tui:manage.hint.field"),
            pair("Enter", "tui:manage.hint.save"),
            pair("Esc", "tui:common.keys.cancel"),
        ],
        Sub::ConfirmDelete(_) | Sub::ConfirmClear => vec![
            pair("Enter / Y", "tui:manage.confirm.yes"),
            pair("Esc", "tui:manage.confirm.no"),
        ],
        Sub::List => {
            let mut hints = vec![
                pair(g.arrows_ud, "tui:common.keys.select"),
                pair("Tab", "tui:manage.hint.tab"),
                pair("Enter", "tui:manage.browser.hint.open"),
            ];
            if view.vault.ready().is_some() {
                hints.push(pair("N", "tui:manage.browser.hint.add"));
            }
            if matches!(view.row(), Some(BrowserRow::Credential(_))) {
                hints.push(pair("D", "tui:manage.browser.hint.delete"));
            }
            if !matches!(view.vault, Section::Unsupported) {
                hints.push(pair("O", "tui:manage.browser.hint.owner"));
            }
            hints.push(pair("R", "tui:manage.hint.refresh"));
            hints.push(pair("Esc", "tui:common.keys.close"));
            hints
        }
    }
}

/// 页签的各行（接在页签条后面）；返回光标所在行。
pub(super) fn lines(
    theme: &Theme,
    view: &BrowserView,
    w: usize,
    lines: &mut Vec<Line<'static>>,
) -> usize {
    match &view.sub {
        Sub::Form(form) => return form_lines(theme, view.owner, form, w, lines),
        Sub::ConfirmDelete(index) => {
            let Some(item) = view.credential(*index) else {
                return 0;
            };
            let text = tf(
                &key("deleteConfirm"),
                &[("domain", &item.domain), ("username", &item.username)],
            );
            lines.extend(note(theme, &text, Tone::Warning, w));
            lines.push(Line::default());
            lines.push(yes_no(theme));
            return lines.len() - 1;
        }
        Sub::ConfirmClear => {
            let count = view.settings.ready().map_or(0, |s| s.remembered_sites);
            lines.push(heading(theme, t(&key("clearConfirmTitle"))));
            let text = tf(&key("clearConfirm"), &[("count", &count.to_string())]);
            lines.extend(note(theme, &text, Tone::Muted, w));
            lines.push(Line::default());
            lines.push(yes_no(theme));
            return lines.len() - 1;
        }
        Sub::List => {}
    }
    let rows = view.rows();
    let split = rows
        .iter()
        .position(|r| matches!(r, BrowserRow::Mode(_)))
        .unwrap_or(rows.len());
    let mut focus = 0;
    let owner = view.owner;
    lines.push(heading(
        theme,
        t(&owner_key(owner, "vault.user", "vault.agent")),
    ));
    let desc = owner_key(owner, "vault.userDesc", "vault.agentDesc");
    lines.extend(note(theme, &t(&desc), Tone::Subtle, w));
    match &view.vault {
        Section::Unsupported => {
            lines.extend(note(theme, &t(&key("vault.unsupported")), Tone::Subtle, w));
        }
        Section::Failed(error) => lines.extend(failed(theme, error, w)),
        Section::Ready(items) if items.is_empty() => {
            let empty = owner_key(owner, "vault.userEmpty", "vault.agentEmpty");
            lines.extend(note(theme, &t(&empty), Tone::Subtle, w));
        }
        Section::Ready(_) => {}
    }
    for (index, item) in rows.iter().enumerate().take(split) {
        row_lines(theme, view, *item, index == view.cursor, w, lines);
        if index == view.cursor {
            focus = lines.len() - 1;
        }
    }
    lines.push(Line::default());
    lines.push(heading(theme, t(&key("agent.title"))));
    match &view.settings {
        Section::Unsupported => {
            lines.extend(note(theme, &t(&key("agent.unsupported")), Tone::Subtle, w));
        }
        Section::Failed(error) => lines.extend(failed(theme, error, w)),
        Section::Ready(_) => {}
    }
    for (index, item) in rows.iter().enumerate().skip(split) {
        row_lines(theme, view, *item, index == view.cursor, w, lines);
        if index == view.cursor {
            focus = lines.len() - 1;
        }
    }
    if let Some(settings) = view.settings.ready() {
        status_lines(theme, settings, w, lines);
    }
    focus
}

fn failed(theme: &Theme, error: &str, w: usize) -> Vec<Line<'static>> {
    note(
        theme,
        &tf(&key("loadFailed"), &[("error", error)]),
        Tone::Danger,
        w,
    )
}

/// 一行（光标所在的登录方式下面再说明它是什么意思）。
fn row_lines(
    theme: &Theme,
    view: &BrowserView,
    item: BrowserRow,
    here: bool,
    w: usize,
    lines: &mut Vec<Line<'static>>,
) {
    let g = theme.glyphs();
    let (left, right) = match item {
        BrowserRow::Credential(i) => match view.credential(i) {
            Some(credential) => credential_spans(theme, credential),
            None => return,
        },
        BrowserRow::Add => (
            vec![
                Span::styled("+ ", theme.fg(Tone::Accent)),
                Span::styled(t(&key("add")), theme.bold(Tone::Accent)),
            ],
            Vec::new(),
        ),
        BrowserRow::Mode(mode) => {
            let current = view.settings.ready().map(|s| s.login_mode.as_str());
            let mark = if current == Some(mode) {
                g.radio_on
            } else {
                g.radio_off
            };
            (
                vec![
                    Span::styled(format!("{mark} "), theme.fg(Tone::Accent)),
                    Span::styled(
                        t(&key(&format!("loginMode.{mode}"))),
                        theme.bold(Tone::Strong),
                    ),
                ],
                Vec::new(),
            )
        }
        BrowserRow::Clear => {
            let count = view.settings.ready().map_or(0, |s| s.remembered_sites);
            let text = tf(&key("clearChoices"), &[("count", &count.to_string())]);
            (
                vec![Span::styled(text, theme.fg(Tone::Warning))],
                Vec::new(),
            )
        }
    };
    lines.push(row(theme, here, left, right, w));
    if let (true, BrowserRow::Mode(mode)) = (here, item) {
        let desc = t(&key(&format!("loginModeDesc.{mode}")));
        lines.extend(note(theme, &desc, Tone::Muted, w));
    }
}

/// 账号一行：网站 · 用户名；右边已验证 / 未验证。
fn credential_spans(
    theme: &Theme,
    credential: &Credential,
) -> (Vec<Span<'static>>, Vec<Span<'static>>) {
    let left = vec![
        Span::styled(credential.domain.clone(), theme.bold(Tone::Strong)),
        Span::styled(
            format!("{SEP}{}", credential.username),
            theme.fg(Tone::Muted),
        ),
    ];
    let (state, tone) = if credential.verified {
        ("verified", Tone::Success)
    } else {
        ("unverified", Tone::Subtle)
    };
    let right = vec![Span::styled(format!("{} ", t(&key(state))), theme.fg(tone))];
    (left, right)
}

/// 浏览引擎、活动会话数（只读）。
fn status_lines(theme: &Theme, settings: &AgentSettings, w: usize, lines: &mut Vec<Line<'static>>) {
    if !settings.backend.is_empty() {
        let name = if BACKENDS.contains(&settings.backend.as_str()) {
            t(&key(&format!("backendName.{}", settings.backend)))
        } else {
            settings.backend.clone()
        };
        lines.extend(note(
            theme,
            &tf(&key("backend"), &[("name", &name)]),
            Tone::Subtle,
            w,
        ));
    }
    let sessions = settings.active_sessions.to_string();
    let text = tf(&key("sessions"), &[("count", &sessions)]);
    lines.extend(note(theme, &text, Tone::Subtle, w));
}

/// 表单：三栏（密码只画圆点），说明，没填全或宿主拒了的原因。
fn form_lines(
    theme: &Theme,
    owner: Owner,
    form: &CredentialForm,
    w: usize,
    lines: &mut Vec<Line<'static>>,
) -> usize {
    let title = if form.id.is_some() {
        "form.titleEdit"
    } else {
        "form.titleNew"
    };
    lines.push(heading(theme, t(&key(title))));
    if owner == Owner::Agent {
        lines.extend(note(theme, &t(&key("form.forAgent")), Tone::Subtle, w));
    }
    lines.push(Line::default());
    let dots = theme.glyphs().dot.repeat(form.password.chars().count());
    let fields = [
        (FIELD_DOMAIN, "form.domain", form.domain.clone()),
        (FIELD_USERNAME, "form.username", form.username.clone()),
        (FIELD_PASSWORD, "form.password", dots),
    ];
    let mut focus = 0;
    for (field, label_key, value) in fields {
        let here = field == form.field;
        let label = t(&key(label_key));
        let pad = " ".repeat(LABEL_COL.saturating_sub(width(&label)).max(1));
        let shown = if value.is_empty() && field == FIELD_DOMAIN {
            Span::styled(t(&key("form.domainPlaceholder")), theme.fg(Tone::Subtle))
        } else {
            Span::styled(value, theme.fg(Tone::Strong))
        };
        let left = vec![
            Span::styled(format!("{label}{pad}"), theme.fg(Tone::Muted)),
            shown,
        ];
        lines.push(row(theme, here, left, Vec::new(), w));
        if here {
            focus = lines.len() - 1;
        }
    }
    lines.push(Line::default());
    lines.extend(note(theme, &t(&key("form.hint")), Tone::Subtle, w));
    if form.id.is_some() {
        lines.extend(note(theme, &t(&key("form.editHint")), Tone::Subtle, w));
    }
    if let Some(error) = &form.error {
        lines.extend(para(theme, &format!("{PAD}{error}"), Tone::Danger, w));
    }
    focus
}

#[cfg(test)]
#[path = "manage_browser_view_tests.rs"]
mod tests;
