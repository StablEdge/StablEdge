//! F1 / `/help`（设计稿 §11）：中号 logo + 全部命令（左栏）+ 快捷键（右栏），占满对话区。

use ratatui::layout::Rect;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::composer::{MODEL_KEY, MODE_KEY};
use super::pixel::PixelLogo;
use crate::app::App;
use crate::commands::{desc_text, visible, COMMANDS};
use crate::term::mouse::SELECT_TEXT_KEY;
use crate::text::{width, wrap_plain};
use crate::theme::logo::{self, MEDIUM_W};
use crate::theme::{Theme, Tone};

/// 命令栏里名字 + 参数占多宽。
const NAME_COL: usize = 28;
/// 快捷键栏里键名占多宽。
const KEY_COL: usize = 20;
/// 头部（logo 和版本）占几行。
const HEAD_H: u16 = 5;
/// 两栏至少这么宽才并排，否则上下排。
const TWO_COLUMNS: u16 = 100;
/// 选文字那一行的键名（说明里写着「按住 Shift 拖动」）。
const SELECT_TEXT_KEY_NAME: &str = "Shift";
/// 能力管理面板的快捷键（宿主有 `manage.list` 才列）。
const MANAGE_KEY: (&str, &str) = ("Ctrl+E", "tui:manage.helpKey");
/// 「终端里没有的」：纯终端不做的面板去哪里操作（对齐稿 t1c §8.3）。
const GUIDES: [&str; 3] = [
    "tui:guide.forgePanel",
    "tui:guide.cliCustom",
    "tui:guide.intakeQueue",
];
/// 指引文字折行宽度（显示格数，两栏并排时也放得下）。
const GUIDE_W: usize = 44;

/// 说明是语言键的按当前语言取（[`desc_text`]）。
const KEYS: [(&str, &str); 19] = [
    ("Enter / Ctrl+J", "tui:help.key.send"),
    ("↑ ↓", "tui:help.key.history"),
    (MODEL_KEY, "tui:help.key.model"),
    ("Ctrl+T", "tui:help.key.thinking"),
    (MODE_KEY, "tui:mode.helpKey"),
    ("Ctrl+O", "tui:todo.helpCtrlO"),
    ("Enter Tab Ctrl+R", "tui:plan.helpKey"),
    ("Ctrl+L", "tui:render.helpCtrlL"),
    ("Ctrl+D", "tui:help.key.changes"),
    ("Ctrl+B", "tui:sidebar.helpKey"),
    ("Ctrl+N", "tui:help.key.window"),
    ("Enter", "tui:harness.helpResume"),
    ("Ctrl+X", "tui:harness.helpAbandon"),
    ("PgUp PgDn Shift+↑↓", "tui:help.key.scroll"),
    ("Ctrl+Home Ctrl+End", "tui:help.key.scroll"),
    ("Esc", "tui:help.key.esc"),
    ("Ctrl+C", "tui:help.key.ctrlC"),
    ("F1", "tui:help.key.thisPage"),
    ("/", "tui:chat.slash.title"),
];
/// 命令栏末尾的两句：终端里改不了的设置去哪看，和纯终端下 Agent 浏览器的限制（Q-262）。
const COMMAND_NOTES: [&str; 2] = ["tui:help.settingsHint", "tui:help.browserNote"];

pub fn draw(frame: &mut Frame, app: &App, body: Rect) {
    let theme = app.theme;
    let area = Rect::new(1, body.y, body.width.saturating_sub(2), body.height);
    let block = theme
        .bordered(Tone::BorderDim)
        .style(theme.bg(Tone::Surface))
        .title(Span::styled(
            format!(" {} ", t!("tui:common.keys.help")),
            theme.bold(Tone::Strong),
        ));
    let inner = block.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(block, area);
    let text_x = if theme.pixels() {
        let grid = logo::medium();
        let logo = PixelLogo {
            grid: &grid,
            theme,
            base: theme.color(Tone::Surface),
        };
        frame.render_widget(logo, Rect::new(inner.x + 1, inner.y, MEDIUM_W, 4));
        inner.x + MEDIUM_W + 3
    } else {
        inner.x + 1
    };
    let head = vec![
        Line::from(Span::styled(
            format!(
                "{} {}",
                t!("tui:common.appTitle"),
                crate::version::app_version()
            ),
            theme.bold(Tone::Strong),
        )),
        Line::from(Span::styled(
            t!("tui:help.hostVersion", version = app.host_version),
            theme.fg(Tone::Muted),
        )),
        Line::default(),
        Line::from(Span::styled(
            t!("tui:help.subtitle"),
            theme.fg(Tone::Subtle),
        )),
    ];
    let head_w = inner.width.saturating_sub(text_x - inner.x);
    frame.render_widget(Paragraph::new(head), Rect::new(text_x, inner.y, head_w, 4));

    let mut commands = vec![Line::from(Span::styled(
        format!(" {}", t!("tui:help.commands")),
        theme.bold(Tone::Muted),
    ))];
    for c in COMMANDS.iter().filter(|c| visible(c)) {
        let args = desc_text(c.args);
        let pad = NAME_COL.saturating_sub(width(c.name) + width(&args) + 2);
        commands.push(Line::from(vec![
            Span::styled(format!("  /{}", c.name), theme.bold(Tone::Accent)),
            Span::styled(format!(" {args}{}", " ".repeat(pad)), theme.fg(Tone::Muted)),
            Span::styled(desc_text(c.desc), theme.fg(Tone::Strong)),
        ]));
    }
    commands.push(Line::default());
    for note in COMMAND_NOTES {
        commands.push(Line::from(Span::styled(
            format!("  {}", desc_text(note)),
            theme.fg(Tone::Subtle),
        )));
    }
    let mut keys = vec![Line::from(Span::styled(
        format!(" {}", t!("tui:help.shortcuts")),
        theme.bold(Tone::Muted),
    ))];
    for (k, d) in KEYS {
        let pad = KEY_COL.saturating_sub(width(k));
        keys.push(Line::from(vec![
            Span::styled(format!("  {k}{}", " ".repeat(pad)), theme.bold(Tone::Muted)),
            Span::styled(desc_text(d), theme.fg(Tone::Strong)),
        ]));
    }
    // 开了鼠标上报才需要说怎么选文字（和启动时那句提示共用一个键）。
    if app.mouse {
        let pad = KEY_COL.saturating_sub(width(SELECT_TEXT_KEY_NAME));
        keys.push(Line::from(vec![
            Span::styled(
                format!("  {SELECT_TEXT_KEY_NAME}{}", " ".repeat(pad)),
                theme.bold(Tone::Muted),
            ),
            Span::styled(desc_text(SELECT_TEXT_KEY), theme.fg(Tone::Strong)),
        ]));
    }
    keys.extend(super::focus::help_lines(&theme, KEY_COL));
    keys.extend(manage_lines(&theme));
    let list_h = inner.height.saturating_sub(HEAD_H);
    let y = inner.y + HEAD_H;
    if inner.width >= TWO_COLUMNS {
        let half = inner.width / 2;
        frame.render_widget(
            Paragraph::new(commands),
            Rect::new(inner.x, y, half, list_h),
        );
        frame.render_widget(
            Paragraph::new(keys),
            Rect::new(inner.x + half, y, inner.width.saturating_sub(half), list_h),
        );
    } else {
        commands.push(Line::default());
        commands.extend(keys);
        frame.render_widget(
            Paragraph::new(commands),
            Rect::new(inner.x, y, inner.width, list_h),
        );
    }
}

/// Ctrl+E 一行（宿主支持时）和「终端里没有的」一节。
fn manage_lines(theme: &Theme) -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    if crate::manage::available() {
        let (k, d) = MANAGE_KEY;
        let pad = KEY_COL.saturating_sub(width(k));
        lines.push(Line::from(vec![
            Span::styled(format!("  {k}{}", " ".repeat(pad)), theme.bold(Tone::Muted)),
            Span::styled(desc_text(d), theme.fg(Tone::Strong)),
        ]));
    }
    lines.push(Line::default());
    lines.push(Line::from(Span::styled(
        format!(" {}", t!("tui:guide.title")),
        theme.bold(Tone::Muted),
    )));
    for key in GUIDES {
        for (i, row) in wrap_plain(&desc_text(key), GUIDE_W).into_iter().enumerate() {
            let lead = if i == 0 { "  - " } else { "    " };
            lines.push(Line::from(Span::styled(
                format!("{lead}{row}"),
                theme.fg(Tone::Subtle),
            )));
        }
    }
    lines
}
