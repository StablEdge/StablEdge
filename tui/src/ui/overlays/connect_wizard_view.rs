//! 新建账号向导的内容（盖住渠道页）：选渠道 → 表单（扫码的只填模型和权限；填凭据的还有账号 id
//! 和掩码显示的凭据）→ 扫码（左边二维码、右边状态、验证码输入、换号确认）。
//!
//! 二维码只在扫码还有效时画（过期、已绑定、被拦之后不画，免得有人再扫）；放不下就提示放大窗口。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::connect_panel::{permission_label, row, scrolled, styled, PAD, SEP};
use super::mobile_panel::{note, para};
use super::plugin_manage_view::CARET;
use crate::connect::scan::Scan;
use crate::connect::wizard::{Field, Form, Stage, Wizard};
use crate::i18n::{t, tf};
use crate::protocol::connect::{login_state, PERMISSIONS};
use crate::theme::{Theme, Tone};
use crate::ui::qr::{self, QrCode};

/// 凭据输入的掩码字符。
const MASK: &str = "*";
/// 二维码右边那栏至少多宽，再窄就不画码。
const TEXT_MIN: u16 = 28;
/// 二维码和文字之间空几格。
const QR_GAP: u16 = 2;

type Lines = Vec<Line<'static>>;

pub(super) fn draw(frame: &mut Frame, theme: &Theme, wizard: &Wizard, inner: Rect) {
    let w = usize::from(inner.width);
    let (mut lines, focus) = match &wizard.stage {
        Stage::Provider { cursor } => provider_lines(theme, wizard, *cursor, w),
        Stage::Form(form) => form_lines(theme, form, w),
        Stage::Scan(scan) => return draw_scan(frame, theme, wizard, scan, inner),
    };
    if let Some(error) = &wizard.error {
        lines.push(Line::default());
        lines.extend(note(theme, error, Tone::Danger, w));
    }
    scrolled(frame, lines, focus, inner);
}

fn provider_lines(theme: &Theme, wizard: &Wizard, cursor: usize, w: usize) -> (Lines, usize) {
    let mut out = vec![Line::default()];
    out.extend(note(
        theme,
        &t("tui:connect.wizard.pickProvider"),
        Tone::Muted,
        w,
    ));
    let mut focus = 0;
    for (i, provider) in wizard.providers.iter().enumerate() {
        let key = if provider.qr_login {
            "tui:connect.wizard.viaQr"
        } else {
            "tui:connect.wizard.viaSecret"
        };
        let left = vec![Span::styled(
            provider.slug.clone(),
            theme.bold(Tone::Strong),
        )];
        let right = vec![styled(t(key), theme, Tone::Subtle), Span::raw(" ")];
        out.push(row(theme, cursor == i, left, right, w));
        if cursor == i {
            focus = out.len() - 1;
        }
    }
    (out, focus)
}

fn label(key: &str) -> String {
    format!("{}{SEP}", t(key))
}

fn form_lines(theme: &Theme, form: &Form, w: usize) -> (Lines, usize) {
    let slug = [("provider", form.provider.slug.as_str())];
    let mut out = vec![Line::default()];
    out.extend(note(
        theme,
        &tf("tui:connect.wizard.formTitle", &slug),
        Tone::Muted,
        w,
    ));
    let mut focus = 0;
    let current = form.field();
    for field in form.fields() {
        let here = *field == current;
        let caret = if here { CARET } else { "" };
        let input = |text: &str, empty: &str| {
            if text.is_empty() && !here {
                styled(t(empty), theme, Tone::Subtle)
            } else {
                styled(format!("{text}{caret}"), theme, Tone::Accent)
            }
        };
        let left = match field {
            Field::AccountId => vec![
                styled(label("tui:connect.wizard.accountId"), theme, Tone::Muted),
                input(&form.account_id, "tui:connect.wizard.required"),
            ],
            Field::Secret => vec![
                styled(label("tui:connect.wizard.secret"), theme, Tone::Muted),
                input(
                    &MASK.repeat(form.secret.chars().count()),
                    "tui:connect.wizard.required",
                ),
            ],
            Field::ModelKey => {
                let empty = if form.provider.qr_login {
                    "tui:connect.wizard.required"
                } else {
                    "tui:connect.channel.defaultModel"
                };
                vec![
                    styled(label("tui:connect.wizard.model"), theme, Tone::Muted),
                    input(&form.model_key, empty),
                ]
            }
            Field::Permission => permission_spans(theme, form),
            Field::Submit => {
                let key = if form.provider.qr_login {
                    "tui:connect.wizard.getQr"
                } else {
                    "tui:connect.wizard.create"
                };
                let tone = if form.ready() {
                    Tone::Accent
                } else {
                    Tone::Subtle
                };
                out.push(Line::default());
                vec![Span::styled(t(key), theme.bold(tone))]
            }
        };
        out.push(row(theme, here, left, Vec::new(), w));
        if *field == Field::Submit && !form.ready() {
            out.extend(note(
                theme,
                &t("tui:connect.wizard.notReady"),
                Tone::Subtle,
                w,
            ));
        }
        if here {
            focus = out.len() - 1;
        }
    }
    (out, focus)
}

/// 权限三档排成一行，当前那档高亮。
fn permission_spans(theme: &Theme, form: &Form) -> Vec<Span<'static>> {
    let mut spans = vec![styled(
        label("tui:connect.wizard.permission"),
        theme,
        Tone::Muted,
    )];
    let current = form.permission();
    for (i, permission) in PERMISSIONS.iter().enumerate() {
        if i > 0 {
            spans.push(Span::raw(PAD));
        }
        let text = permission_label(permission);
        spans.push(if *permission == current {
            Span::styled(format!("[{text}]"), theme.bold(Tone::Accent))
        } else {
            styled(text, theme, Tone::Subtle)
        });
    }
    spans
}

/// 这一轮扫码的状态说明。不认识的状态（宿主比客户端新）原样带上。
fn state_text(scan: &Scan) -> (String, Tone) {
    let key = match scan.state.as_str() {
        _ if scan.expired() => ("tui:connect.wizard.state.expired", Tone::Danger),
        login_state::WAITING => ("tui:connect.wizard.state.waiting", Tone::Muted),
        login_state::SCANNED => ("tui:connect.wizard.state.scanned", Tone::Accent),
        login_state::NEED_VERIFY_CODE => ("tui:connect.wizard.state.needVerifyCode", Tone::Warning),
        login_state::VERIFY_CODE_BLOCKED => {
            ("tui:connect.wizard.state.verifyCodeBlocked", Tone::Danger)
        }
        login_state::ALREADY_BOUND => ("tui:connect.wizard.state.alreadyBound", Tone::Danger),
        login_state::CONFIRMED => ("tui:connect.wizard.state.confirmed", Tone::Success),
        other => {
            let text = tf("tui:connect.wizard.state.unknown", &[("state", other)]);
            return (text, Tone::Warning);
        }
    };
    (t(key.0), key.1)
}

fn draw_scan(frame: &mut Frame, theme: &Theme, wizard: &Wizard, scan: &Scan, inner: Rect) {
    let n = scan.modules.len();
    let room = inner.width.saturating_sub(1 + QR_GAP + TEXT_MIN);
    let shape = scan
        .live()
        .then(|| qr::pick(theme, n, room, inner.height.saturating_sub(1)))
        .flatten();
    let drawn = shape.is_some();
    let text_area = if let Some(shape) = shape {
        let (cols, rows) = shape.size(n);
        let code = QrCode {
            modules: &scan.modules,
            theme: *theme,
            shape,
        };
        frame.render_widget(code, Rect::new(inner.x + 1, inner.y + 1, cols, rows));
        let x = inner.x + 1 + cols + QR_GAP;
        Rect::new(
            x,
            inner.y,
            inner.right().saturating_sub(x + 1),
            inner.height,
        )
    } else {
        Rect::new(
            inner.x + 1,
            inner.y,
            inner.width.saturating_sub(2),
            inner.height,
        )
    };
    let w = usize::from(text_area.width);
    let mut lines = vec![Line::default()];
    if scan.live() {
        let key = if drawn {
            "tui:connect.wizard.scanHint"
        } else {
            "tui:connect.wizard.qrTooSmall"
        };
        lines.extend(para(theme, &t(key), Tone::Strong, w));
        lines.push(Line::default());
    }
    let (state, tone) = state_text(scan);
    lines.extend(para(theme, &state, tone, w));
    if let Some(code) = &scan.verify {
        lines.push(Line::default());
        lines.push(Line::from(vec![
            styled(label("tui:connect.wizard.verifyCode"), theme, Tone::Muted),
            styled(format!("{code}{CARET}"), theme, Tone::Accent),
        ]));
    }
    if scan.identity_changed {
        lines.push(Line::default());
        lines.extend(para(
            theme,
            &t("tui:connect.wizard.identityChanged"),
            Tone::Warning,
            w,
        ));
    }
    if scan.poll.is_none() && scan.verify.is_none() && !scan.identity_changed {
        lines.push(Line::default());
        lines.extend(para(
            theme,
            &t("tui:connect.wizard.retryHint"),
            Tone::Subtle,
            w,
        ));
    }
    if let Some(error) = &wizard.error {
        lines.push(Line::default());
        lines.extend(para(theme, error, Tone::Danger, w));
    }
    frame.render_widget(Paragraph::new(lines), text_area);
}
