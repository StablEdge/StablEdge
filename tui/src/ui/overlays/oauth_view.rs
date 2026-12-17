//! 授权浮层（占满对话区，同 `/mobile`）：选凭据、填 client secret、授权地址、粘贴框、倒计时。
//! 地址按格硬切成几行纯文本照常画（能复制），画完由主循环按返回的位置补写 OSC 8（见 `term::hyperlink`）。
//! 文案在 `tui:oauth.*`。

use ratatui::buffer::Cell;
use ratatui::layout::{Position, Rect};
use ratatui::style::Modifier;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::mobile_panel::para;
use super::spread;
use crate::i18n::{t, tf};
use crate::oauth::{left_secs, now_ms, paste_hint_key, Flow, OAuthPanel, Stage};
use crate::term::hyperlink::Link;
use crate::text::{countdown, tail_fit, width};
use crate::theme::{Theme, Tone};
use crate::ui::fill;

#[path = "forge_token_view.rs"]
mod token;

#[path = "oauth_run_view.rs"]
mod run;

const TITLE_KEY: &str = "tui:oauth.title";
const CHOOSE_KEY: &str = "tui:oauth.choose";
const SECRET_KEY: &str = "tui:oauth.secretPrompt";
const STARTING_KEY: &str = "tui:oauth.starting";
const BROWSER_OPENED_KEY: &str = "tui:oauth.browserOpened";
const OPEN_THIS_KEY: &str = "tui:oauth.openThis";
const WAITING_KEY: &str = "tui:oauth.waiting";
const SUBMITTED_KEY: &str = "tui:oauth.submitted";
/// 设备码类要输入的码：「输入码：」后面紧跟着码（粗体）。
const USER_CODE_KEY: &str = "tui:oauth.userCodeLabel";
const DEVICE_TITLE_KEY: &str = "tui:oauth.device.loginTitle";
const DEVICE_OPEN_KEY: &str = "tui:oauth.device.openThis";
const DEVICE_SCAN_KEY: &str = "tui:oauth.device.scan";
const RUN_TITLE_KEY: &str = "tui:oauth.runYourself.title";
const RUN_HINT_KEY: &str = "tui:oauth.runYourself.hint";
const RUN_AFTER_KEY: &str = "tui:oauth.runYourself.after";
const EXPIRES_IN_KEY: &str = "tui:oauth.expiresIn";
const EXPIRED_KEY: &str = "tui:oauth.expired";
/// 文字离边框几格。
const PAD: u16 = 2;
/// 输入行前面的提示符。
const PROMPT: &str = "> ";
/// client secret 只显示成这个。
const MASK: char = '*';

/// 底边与提示行用的按键说明（随这一步换）。
pub fn oauth_hints(theme: &Theme, panel: &OAuthPanel) -> Vec<(String, String)> {
    let pair = |k: &str, d: &str| (k.to_owned(), t(d));
    match &panel.stage {
        Stage::Choose { .. } => vec![
            pair(theme.glyphs().arrows_ud, "tui:common.keys.select"),
            pair("Enter", "tui:oauth.hint.authorize"),
            pair("Esc", "tui:common.keys.close"),
        ],
        Stage::Secret { .. } => vec![
            pair("Enter", "tui:oauth.hint.saveSecret"),
            pair("Ctrl+U", "tui:oauth.hint.clear"),
            pair("Esc", "tui:common.keys.cancel"),
        ],
        Stage::Starting => Vec::new(),
        Stage::RunYourself { .. } => vec![pair("Esc", "tui:common.keys.close")],
        Stage::Run(step) => run::hints(step),
        Stage::Flow { flow, .. } if flow.manual_paste => vec![
            pair("Enter", "tui:oauth.hint.submit"),
            pair("Ctrl+U", "tui:oauth.hint.clear"),
            pair("Esc", "tui:oauth.hint.cancel"),
        ],
        Stage::Flow { .. } => vec![pair("Esc", "tui:oauth.hint.cancel")],
        Stage::Token(form) => token::hints(form),
    }
}

/// 按显示宽度硬切（地址里没有空格，不能按词折）；控制字符丢掉。
pub(super) fn chunks(text: &str, w: usize) -> Vec<String> {
    let w = w.max(1);
    let mut out: Vec<String> = Vec::new();
    let mut used = w;
    for ch in text.chars().filter(|c| !c.is_control()) {
        let cw = width(ch.encode_utf8(&mut [0; 4]));
        if used + cw > w {
            out.push(String::new());
            used = 0;
        }
        if let Some(row) = out.last_mut() {
            row.push(ch);
        }
        used += cw;
    }
    out
}

/// 右上角的倒计时；到点只说「已过期」，等宿主推了结（不自己取消）。
fn countdown_span(theme: &Theme, flow: &Flow) -> Option<Span<'static>> {
    let left = left_secs(flow.expires_at, now_ms())?;
    Some(if left == 0 {
        Span::styled(format!(" {} ", t(EXPIRED_KEY)), theme.bold(Tone::Danger))
    } else {
        let time = countdown(left);
        let text = tf(EXPIRES_IN_KEY, &[("time", &time)]);
        Span::styled(format!(" {text} "), theme.fg(Tone::Warning))
    })
}

/// 一页里的各行，外加地址从第几行起、光标在哪（行号，列）。
struct View {
    lines: Vec<Line<'static>>,
    url: Option<(usize, Vec<String>)>,
    cursor: Option<(usize, u16)>,
    w: usize,
}

impl View {
    fn text(&mut self, theme: &Theme, text: &str, tone: Tone) {
        self.lines.extend(para(theme, text, tone, self.w));
    }

    fn blank(&mut self) {
        self.lines.push(Line::default());
    }

    /// 单行输入：太长时露出最后一段，光标停在末尾。
    fn input(&mut self, theme: &Theme, shown: &str) {
        let room = self.w.saturating_sub(width(PROMPT) + 1);
        let tail = tail_fit(shown, room);
        let col = width(PROMPT) + width(&tail);
        self.cursor = Some((self.lines.len(), u16::try_from(col).unwrap_or(u16::MAX)));
        let line = Line::from(vec![
            Span::styled(PROMPT, theme.bold(Tone::Accent)),
            Span::styled(tail, theme.fg(Tone::Strong)),
        ]);
        self.lines
            .push(fill(line, self.w, theme.bg(Tone::Surface2)));
    }

    fn error(&mut self, theme: &Theme, panel: &OAuthPanel) {
        if let Some(error) = &panel.error {
            self.text(theme, error, Tone::Danger);
        }
    }
}

fn choose_lines(view: &mut View, theme: &Theme, panel: &OAuthPanel) {
    let Stage::Choose {
        credentials,
        cursor,
    } = &panel.stage
    else {
        return;
    };
    let g = theme.glyphs();
    view.text(theme, &t(CHOOSE_KEY), Tone::Muted);
    view.blank();
    for (i, credential) in credentials.iter().enumerate() {
        let here = i == *cursor;
        let label = if credential.kind.is_empty() {
            credential.id.clone()
        } else {
            format!("{} ({})", credential.kind, credential.id)
        };
        let left = vec![
            Span::styled(if here { g.bar } else { " " }, theme.fg(Tone::Accent)),
            Span::raw(" "),
            Span::styled(label, theme.bold(Tone::Strong)),
        ];
        let right = vec![
            Span::styled(t(credential.status_key()), theme.fg(Tone::Muted)),
            Span::raw(" "),
        ];
        let line = spread(left, right, view.w);
        view.lines.push(if here {
            fill(line, view.w, theme.selected())
        } else {
            line
        });
    }
}

/// `qr`：左边画了二维码（设备码类）。
fn flow_lines(view: &mut View, theme: &Theme, panel: &OAuthPanel, qr: bool) {
    let Stage::Flow {
        flow,
        input,
        submitted,
    } = &panel.stage
    else {
        return;
    };
    let intro = match (flow.domain.device_code(), flow.browser_opened) {
        (true, _) => DEVICE_OPEN_KEY,
        (false, true) => BROWSER_OPENED_KEY,
        (false, false) => OPEN_THIS_KEY,
    };
    view.text(theme, &t(intro), Tone::Strong);
    view.blank();
    let rows = chunks(&flow.url, view.w);
    let style = theme.fg(Tone::Accent).add_modifier(Modifier::UNDERLINED);
    view.url = Some((view.lines.len(), rows.clone()));
    view.lines.extend(
        rows.into_iter()
            .map(|row| Line::from(Span::styled(row, style))),
    );
    if let Some(code) = &flow.user_code {
        view.blank();
        view.lines.push(Line::from(vec![
            Span::styled(t(USER_CODE_KEY), theme.fg(Tone::Muted)),
            Span::styled(code.clone(), theme.bold(Tone::Strong)),
        ]));
    }
    if qr {
        view.blank();
        view.text(theme, &t(DEVICE_SCAN_KEY), Tone::Muted);
    }
    view.blank();
    if !flow.manual_paste {
        return view.text(theme, &t(WAITING_KEY), Tone::Subtle);
    }
    // 提示按回调方式选（custom_scheme 要说清浏览器跳 `stabledge://` 时怎么做，按 Q-268）。
    view.text(theme, &t(paste_hint_key(panel.callback)), Tone::Muted);
    view.input(theme, input);
    view.error(theme, panel);
    if *submitted {
        view.text(theme, &t(SUBMITTED_KEY), Tone::Subtle);
    }
}

/// 画浮层，返回这一帧要补写 OSC 8 的地址各段。
pub fn oauth_panel(frame: &mut Frame, theme: &Theme, panel: &OAuthPanel, body: Rect) -> Vec<Link> {
    let area = Rect::new(1, body.y, body.width.saturating_sub(2), body.height);
    let hints = oauth_hints(theme, panel);
    let pairs: Vec<(&str, &str)> = hints
        .iter()
        .map(|(k, d)| (k.as_str(), d.as_str()))
        .collect();
    let title_key = match (&panel.stage, panel.domain.device_code()) {
        (Stage::RunYourself { .. }, _) => RUN_TITLE_KEY,
        (Stage::Run(step), _) => run::title_key(step),
        (Stage::Token(_), _) => token::TITLE_KEY,
        (_, true) => DEVICE_TITLE_KEY,
        _ => TITLE_KEY,
    };
    let title = tf(title_key, &[("name", &panel.name)]);
    let mut block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(format!(" {title} "), theme.bold(Tone::Strong)))
        .title_bottom(crate::ui::cards::keys_hint(theme, &pairs));
    if let Some(span) = panel.flow().and_then(|f| countdown_span(theme, f)) {
        block = block.title(Line::from(span).right_aligned());
    }
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    let text = Rect::new(
        inner.x + PAD,
        inner.y,
        inner.width.saturating_sub(PAD * 2),
        inner.height,
    );
    let (text, qr) = match panel.flow() {
        Some(flow) => super::oauth_qr::place(frame, theme, flow, text),
        None => (text, false),
    };
    let mut view = View {
        lines: vec![Line::default()],
        url: None,
        cursor: None,
        w: usize::from(text.width),
    };
    match &panel.stage {
        Stage::Choose { .. } => choose_lines(&mut view, theme, panel),
        Stage::Secret { input, .. } => {
            view.text(theme, &t(SECRET_KEY), Tone::Muted);
            view.blank();
            let mask: String = input.chars().map(|_| MASK).collect();
            view.input(theme, &mask);
            view.error(theme, panel);
        }
        Stage::Starting => view.text(theme, &t(STARTING_KEY), Tone::Muted),
        Stage::Flow { .. } => flow_lines(&mut view, theme, panel, qr),
        Stage::Token(form) => token::lines(&mut view, theme, panel, form),
        Stage::Run(step) => run::lines(&mut view, theme, panel, step),
        // 只显示，不执行；按格硬切，整条能复制。
        Stage::RunYourself { command_line } => {
            view.text(theme, &t(RUN_HINT_KEY), Tone::Muted);
            view.blank();
            let style = theme.bold(Tone::Accent);
            let rows = chunks(command_line, view.w);
            view.lines.extend(
                rows.into_iter()
                    .map(|row| Line::from(Span::styled(row, style))),
            );
            // 跑完回来怎么做（Esc 关掉后能力目录重拉，状态重新检查）。
            view.blank();
            view.text(theme, &t(RUN_AFTER_KEY), Tone::Subtle);
        }
    }
    let View {
        lines, url, cursor, ..
    } = view;
    frame.render_widget(Paragraph::new(lines), text);
    let row_y = |index: usize| {
        u16::try_from(index)
            .ok()
            .map(|i| text.y.saturating_add(i))
            .filter(|y| *y < text.bottom())
    };
    if let Some((y, col)) = cursor.and_then(|(row, col)| Some((row_y(row)?, col))) {
        frame.set_cursor_position(Position::new(text.x + col.min(text.width), y));
    }
    let target = panel
        .flow()
        .map(|f| f.url.as_str())
        .or_else(|| token::link(panel));
    let (Some((first, rows)), Some(target)) = (url, target) else {
        return Vec::new();
    };
    rows.into_iter()
        .enumerate()
        .filter_map(|(i, row)| {
            let y = row_y(first + i)?;
            let style = frame
                .buffer_mut()
                .cell((text.x, y))
                .map(Cell::style)
                .unwrap_or_default();
            Some(Link {
                x: text.x,
                y,
                text: row,
                url: target.to_owned(),
                style,
            })
        })
        .collect()
}
