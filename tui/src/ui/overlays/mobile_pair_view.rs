//! `/mobile` 面板的配对视图。二维码一定要有（纯终端里手抄配对链接太长），按地方大小四档：
//! 1. 左边二维码（含规范的 4 模块静区），右边步骤、去哪确认、有效期、地址和备用链接；
//! 2. 右边放不下文字：二维码单独画在上面，有效期、地址和备用链接挪到下面（静区不够时退到 2）；
//! 3. 面板里放不下：整屏只画码（不要面板外框、状态栏和输入框，静区 2），码下面一行说明；
//!    手机确认卡开着时不盖住它，不走这一档；
//! 4. 还放不下：明确提示最大化窗口或调小字号到至少几列几行（按当前码的模块数实时算），
//!    窗口一调大，下一帧就画出码。
//!
//! 配对链接（它本身就是配对码）只作备用，始终排在最后。画法（半块 / 色块）和写死的黑白见
//! [`crate::ui::qr`]。

use ratatui::layout::{Alignment, Rect};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Clear, Paragraph};
use ratatui::Frame;

use super::mobile_panel::para;
use crate::i18n::{t, tf};
use crate::mobile::{expiry, now_secs, Expiry, Pairing};
use crate::text::{countdown, truncate};
use crate::theme::{Theme, Tone};
use crate::ui::qr::{self, QrCode, Shape};

/// 二维码右边那栏至少多宽，再窄就把文字挪到码下面。
const TEXT_MIN: u16 = 24;
/// 二维码和文字之间空几格。
const QR_GAP: u16 = 2;
/// 面板里左右各空一格。
const MARGIN: u16 = 1;
/// 多个地址之间。
const ADDRESS_SEP: &str = ", ";
/// 扫码后在本机确认（终端里也会弹确认卡，同图形版的说法）。
const SCAN_HINT_KEY: &str = "kb:channel.mobile.scanHint";
/// 配对三步（图形版同一套文案，第二步说的就是「扫左边的二维码」，所以只在第 1 档显示）。
const STEP_KEYS: [&str; 3] = [
    "kb:channel.mobile.pairStep1",
    "kb:channel.mobile.pairStep2",
    "kb:channel.mobile.pairStep3",
];
/// 备用链接前那一句。
const BACKUP_KEY: &str = "tui:mobile.qr.backup";
/// 第 3 档码下面那一行：去哪确认、有效期、按键。
const CODE_ONLY_KEY: &str = "tui:mobile.qr.codeOnly";
/// 第 4 档：「请最大化窗口或调小字号，让终端至少有 X 列 × Y 行」。
const TOO_SMALL_KEY: &str = "tui:mobile.qr.tooSmall";

/// 有效期那一行。
fn expiry_line(theme: &Theme, pairing: &Pairing, w: usize) -> Vec<Line<'static>> {
    match expiry(pairing.expires_at, now_secs()) {
        Expiry::Never => para(theme, &t("kb:channel.mobile.qrNoExpiry"), Tone::Muted, w),
        Expiry::Left(secs) => {
            let time = countdown(secs);
            let text = tf("kb:channel.mobile.expiresIn", &[("time", &time)]);
            para(theme, &text, Tone::Warning, w)
        }
        Expiry::Expired => para(theme, &t("tui:mobile.qr.expired"), Tone::Danger, w),
    }
}

/// 局域网地址（`主机:端口`）与中转地址：扫不了码时手机上手动连用。
fn address_lines(theme: &Theme, pairing: &Pairing, w: usize) -> Vec<Line<'static>> {
    let mut out = Vec::new();
    if !pairing.hosts.is_empty() && pairing.port > 0 {
        let address = pairing
            .hosts
            .iter()
            .map(|h| format!("{h}:{}", pairing.port))
            .collect::<Vec<_>>()
            .join(ADDRESS_SEP);
        let text = tf("tui:mobile.qr.address", &[("address", &address)]);
        out.extend(para(theme, &text, Tone::Subtle, w));
    }
    if let Some(url) = &pairing.relay_url {
        let text = tf("kb:channel.mobile.relayHost", &[("url", url)]);
        out.extend(para(theme, &text, Tone::Subtle, w));
    }
    out
}

/// 三档共用的尾巴：去哪确认、有效期、地址，最后是备用链接。
fn tail(theme: &Theme, pairing: &Pairing, w: usize) -> Vec<Line<'static>> {
    let mut lines = para(theme, &t(SCAN_HINT_KEY), Tone::Muted, w);
    lines.extend(expiry_line(theme, pairing, w));
    lines.push(Line::default());
    lines.extend(address_lines(theme, pairing, w));
    lines.extend(para(theme, &t(BACKUP_KEY), Tone::Muted, w));
    lines.extend(para(theme, &pairing.uri, Tone::Accent, w));
    lines
}

fn title(theme: &Theme) -> Line<'static> {
    Line::from(Span::styled(
        t("kb:channel.mobile.addPhone"),
        theme.bold(Tone::Strong),
    ))
}

/// 在 `(x, y)` 画码，返回占的列数和行数。
fn paint(
    frame: &mut Frame,
    theme: &Theme,
    pairing: &Pairing,
    x: u16,
    y: u16,
    shape: Shape,
) -> (u16, u16) {
    let (cols, rows) = shape.size(pairing.modules.len());
    let code = QrCode {
        modules: &pairing.modules,
        theme: *theme,
        shape,
    };
    frame.render_widget(code, Rect::new(x, y, cols, rows));
    (cols, rows)
}

/// `inner` 是面板里面；`screen` 是放不下时能整屏只画码的地方（确认卡开着时为 `None`）。
pub(super) fn draw_pairing(
    frame: &mut Frame,
    theme: &Theme,
    pairing: &Pairing,
    inner: Rect,
    screen: Option<Rect>,
) {
    let n = pairing.modules.len();
    let [preferred, narrow] = qr::shapes(theme);
    let beside_room = inner.width.saturating_sub(MARGIN + QR_GAP + TEXT_MIN);
    let alone_room = inner.width.saturating_sub(MARGIN * 2);
    if preferred.fits(n, beside_room, inner.height) {
        return beside(frame, theme, pairing, inner, preferred);
    }
    let alone = [preferred, narrow]
        .into_iter()
        .find(|s| s.fits(n, alone_room, inner.height));
    if let Some(shape) = alone {
        return above(frame, theme, pairing, inner, shape);
    }
    match screen {
        Some(screen) if narrow.fits(n, screen.width, screen.height) => {
            code_only(frame, theme, pairing, screen, narrow)
        }
        _ => too_small(frame, theme, pairing, inner, narrow, screen),
    }
}

/// 第 1 档：码在左，文字在右。
fn beside(frame: &mut Frame, theme: &Theme, pairing: &Pairing, inner: Rect, shape: Shape) {
    let (cols, _) = paint(frame, theme, pairing, inner.x + MARGIN, inner.y, shape);
    let x = inner.x + MARGIN + cols + QR_GAP;
    let w = inner.right().saturating_sub(x + MARGIN);
    let wide = usize::from(w);
    let mut lines = vec![Line::default(), title(theme), Line::default()];
    for (i, key) in STEP_KEYS.iter().enumerate() {
        let step = format!("{}. {}", i + 1, t(key));
        lines.extend(para(theme, &step, Tone::Strong, wide));
    }
    lines.push(Line::default());
    lines.extend(tail(theme, pairing, wide));
    frame.render_widget(
        Paragraph::new(lines),
        Rect::new(x, inner.y, w, inner.height),
    );
}

/// 第 2 档：码在上，文字在下。
fn above(frame: &mut Frame, theme: &Theme, pairing: &Pairing, inner: Rect, shape: Shape) {
    let (_, rows) = paint(frame, theme, pairing, inner.x + MARGIN, inner.y, shape);
    let w = inner.width.saturating_sub(MARGIN * 2);
    let text = Rect::new(
        inner.x + MARGIN,
        inner.y + rows,
        w,
        inner.height.saturating_sub(rows),
    );
    frame.render_widget(Paragraph::new(tail(theme, pairing, usize::from(w))), text);
}

/// 第 3 档：整屏只画码，居中；下面还有一行就写说明。
fn code_only(frame: &mut Frame, theme: &Theme, pairing: &Pairing, screen: Rect, shape: Shape) {
    let (cols, rows) = shape.size(pairing.modules.len());
    frame.render_widget(Clear, screen);
    frame.render_widget(Block::default().style(theme.bg(Tone::Surface)), screen);
    let with_line = screen.height > rows;
    let used = rows + u16::from(with_line);
    let x = screen.x + screen.width.saturating_sub(cols) / 2;
    let y = screen.y + screen.height.saturating_sub(used) / 2;
    paint(frame, theme, pairing, x, y, shape);
    if !with_line {
        return;
    }
    let left = match expiry(pairing.expires_at, now_secs()) {
        Expiry::Expired => None,
        Expiry::Never => Some(t("kb:channel.mobile.qrNoExpiry")),
        Expiry::Left(secs) => {
            let time = countdown(secs);
            Some(tf("kb:channel.mobile.expiresIn", &[("time", &time)]))
        }
    };
    // 过期了只说过期（那句里已经说了按 r 重新生成）。
    let (text, tone) = match left {
        Some(left) => (tf(CODE_ONLY_KEY, &[("expiry", &left)]), Tone::Muted),
        None => (t("tui:mobile.qr.expired"), Tone::Danger),
    };
    let line = Line::from(Span::styled(
        truncate(&text, usize::from(screen.width)),
        theme.fg(tone),
    ));
    let area = Rect::new(screen.x, y + rows, screen.width, 1);
    frame.render_widget(Paragraph::new(line).alignment(Alignment::Center), area);
}

/// 第 4 档：放大窗口的提示。`shape` 是最省地方的画法，按它算至少要多大：能整屏画时
/// 按整屏只画码算，否则按面板里面算（加上面板外框和左右空格）。
fn too_small(
    frame: &mut Frame,
    theme: &Theme,
    pairing: &Pairing,
    inner: Rect,
    shape: Shape,
    full: Option<Rect>,
) {
    let screen = frame.area();
    let (cols, rows) = shape.size(pairing.modules.len());
    let (need_w, need_h) = match full {
        Some(full) => (
            cols.saturating_add(screen.width.saturating_sub(full.width)),
            rows.saturating_add(screen.height.saturating_sub(full.height)),
        ),
        None => (
            cols.saturating_add(MARGIN * 2)
                .saturating_add(screen.width.saturating_sub(inner.width)),
            rows.saturating_add(screen.height.saturating_sub(inner.height)),
        ),
    };
    let hint = tf(
        TOO_SMALL_KEY,
        &[
            ("cols", &need_w.to_string()),
            ("rows", &need_h.to_string()),
            ("width", &screen.width.to_string()),
            ("height", &screen.height.to_string()),
        ],
    );
    let w = inner.width.saturating_sub(MARGIN * 2);
    let wide = usize::from(w);
    let mut lines = vec![Line::default(), title(theme), Line::default()];
    lines.extend(para(theme, &hint, Tone::Warning, wide));
    lines.push(Line::default());
    lines.extend(tail(theme, pairing, wide));
    let area = Rect::new(inner.x + MARGIN, inner.y, w, inner.height);
    frame.render_widget(Paragraph::new(lines), area);
}

#[cfg(test)]
#[path = "mobile_pair_view_tests.rs"]
mod tests;
