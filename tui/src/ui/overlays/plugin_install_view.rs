//! 插件安装面板的内容：版本与升级差异、发布者、签名、包路径、必需 / 可选权限（只有宿主级的能勾）、
//! 要 trusted 执行的 Worker、升级会删掉的旧凭据，再是「开发者模式」「允许 trusted」两个勾选、
//! 「安装」行、不能装的原因、二次确认和最近一次失败。

use ratatui::text::{Line, Span};

use super::connect_panel::{check, row, styled, PAD, SEP};
use super::mobile_panel::note;
use crate::connect::install::{Blocked, Permission, PluginInstall, Row};
use crate::i18n::{t, tf};
use crate::protocol::connect::signature;
use crate::theme::{Theme, Tone};

fn signature_line(theme: &Theme, sig: &str, w: usize) -> Vec<Line<'static>> {
    let (text, tone) = match sig {
        signature::OFFICIAL => (t("tui:manage.install.signatureOfficial"), Tone::Success),
        signature::UNSIGNED => (t("tui:manage.install.signatureUnsigned"), Tone::Warning),
        signature::INVALID => (t("tui:manage.install.signatureInvalid"), Tone::Danger),
        other => (
            tf("tui:plugin.install.signatureOther", &[("signature", other)]),
            Tone::Warning,
        ),
    };
    note(theme, &text, tone, w)
}

fn header(theme: &Theme, key: &str, tone: Tone) -> Line<'static> {
    Line::from(vec![Span::raw(PAD), Span::styled(t(key), theme.bold(tone))])
}

/// 一项权限的文字：权限名，宿主级的带上 Worker。
fn permission_text(p: &Permission) -> String {
    match &p.worker {
        Some(worker) => format!("{}{SEP}{worker}", p.permission),
        None => p.permission.clone(),
    }
}

fn bullets(theme: &Theme, items: &[String], tone: Tone, w: usize) -> Vec<Line<'static>> {
    let bullet = theme.glyphs().bullet;
    items
        .iter()
        .flat_map(|item| note(theme, &format!("{bullet} {item}"), tone, w))
        .collect()
}

/// 返回各行和光标所在行。
pub(super) fn lines(theme: &Theme, panel: &PluginInstall, w: usize) -> (Vec<Line<'static>>, usize) {
    let p = &panel.preview;
    let here = panel.row();
    let mut out = vec![Line::default()];
    let mut focus = 0;
    let mut title = vec![
        Span::raw(PAD),
        Span::styled(p.name.clone(), theme.bold(Tone::Strong)),
    ];
    if !p.version.is_empty() {
        title.push(styled(format!("{SEP}{}", p.version), theme, Tone::Muted));
    }
    if p.plugin_id != p.name {
        title.push(styled(format!("{SEP}{}", p.plugin_id), theme, Tone::Subtle));
    }
    out.push(Line::from(title));
    if let Some(from) = &p.upgrade_from {
        let text = tf(
            "tui:manage.install.upgradeFrom",
            &[("from", from), ("to", &p.version)],
        );
        out.extend(note(theme, &text, Tone::Accent, w));
    }
    if !p.publisher.is_empty() {
        let text = tf(
            "tui:plugin.install.publisher",
            &[("publisher", &p.publisher)],
        );
        out.extend(note(theme, &text, Tone::Muted, w));
    }
    out.extend(signature_line(theme, &p.signature, w));
    let path = tf("tui:plugin.install.path", &[("path", &panel.path)]);
    out.extend(note(theme, &path, Tone::Subtle, w));
    if !p.required.is_empty() {
        out.push(Line::default());
        out.push(header(
            theme,
            "tui:manage.install.permissionsRequired",
            Tone::Muted,
        ));
        let items: Vec<String> = p.required.iter().map(permission_text).collect();
        out.extend(bullets(theme, &items, Tone::Strong, w));
    }
    if !p.optional.is_empty() {
        out.push(Line::default());
        out.push(header(
            theme,
            "tui:manage.install.permissionsOptional",
            Tone::Muted,
        ));
        for (i, perm) in p.optional.iter().enumerate() {
            if !perm.selectable() {
                let text = tf(
                    "tui:plugin.install.notGrantable",
                    &[("permission", &permission_text(perm))],
                );
                out.extend(note(theme, &text, Tone::Subtle, w));
                continue;
            }
            let left = vec![
                check(theme, panel.granted[i]),
                Span::raw(" "),
                styled(permission_text(perm), theme, Tone::Strong),
            ];
            out.push(row(theme, here == Row::Optional(i), left, Vec::new(), w));
            if here == Row::Optional(i) {
                focus = out.len() - 1;
            }
        }
    }
    if !p.trusted_workers.is_empty() {
        out.push(Line::default());
        out.push(header(
            theme,
            "tui:manage.install.trustedWorkers",
            Tone::Warning,
        ));
        out.extend(bullets(theme, &p.trusted_workers, Tone::Strong, w));
    }
    if !p.credentials_removed.is_empty() {
        out.push(Line::default());
        out.push(header(
            theme,
            "tui:manage.install.credentialsRemoved",
            Tone::Warning,
        ));
        out.extend(bullets(theme, &p.credentials_removed, Tone::Warning, w));
    }
    out.push(Line::default());
    let at = action_rows(theme, panel, here, w, &mut out);
    focus = at.unwrap_or(focus);
    (out, focus)
}

/// 两个勾选、「安装」行、不能装的原因、二次确认、失败原因；返回光标行（在这一段里时）。
fn action_rows(
    theme: &Theme,
    panel: &PluginInstall,
    here: Row,
    w: usize,
    out: &mut Vec<Line<'static>>,
) -> Option<usize> {
    let mut focus = None;
    for r in panel.rows() {
        let left = match r {
            Row::Optional(_) => continue,
            Row::DeveloperMode => vec![
                check(theme, panel.developer_mode),
                Span::raw(" "),
                styled(t("tui:manage.install.developerMode"), theme, Tone::Strong),
            ],
            Row::ApproveTrusted => vec![
                check(theme, panel.approve_trusted),
                Span::raw(" "),
                styled(t("tui:plugin.install.approveTrusted"), theme, Tone::Strong),
            ],
            Row::Install => {
                let tone = if panel.blocked().is_some() {
                    Tone::Subtle
                } else {
                    Tone::Accent
                };
                vec![Span::styled(
                    t("tui:plugin.install.install"),
                    theme.bold(tone),
                )]
            }
        };
        out.push(row(theme, here == r, left, Vec::new(), w));
        if here == r {
            focus = Some(out.len() - 1);
        }
    }
    let blocked = match panel.blocked() {
        Some(Blocked::NeedDeveloperMode) => Some("tui:plugin.install.needDeveloperMode"),
        Some(Blocked::NeedTrusted) => Some("tui:plugin.install.needTrusted"),
        None => None,
    };
    if let Some(key) = blocked {
        out.extend(note(theme, &t(key), Tone::Subtle, w));
    }
    if panel.confirming {
        let name = [("name", panel.preview.name.as_str())];
        out.extend(note(
            theme,
            &tf("tui:manage.install.confirm", &name),
            Tone::Warning,
            w,
        ));
        focus = Some(out.len() - 1);
    }
    if let Some(error) = &panel.error {
        out.extend(note(theme, error, Tone::Danger, w));
        focus = Some(out.len() - 1);
    }
    focus
}
