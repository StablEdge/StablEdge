//! 状态栏（设计稿 §1）：浅底一行。左边品牌（变色的 `✦` + StablEdge）和从重要到次要的信息，
//! 右边模型和状态；宽度不够时先保右边，左边从后往前截。

use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use ratatui::Frame;

use super::pixel::px_color;
use super::spans_width;
use crate::app::App;
use crate::commands::effort_label;
use crate::text::{truncate, width};
use crate::theme::{Theme, Tone};

#[path = "status_fit.rs"]
mod fit;

/// 左边每段最少留几格，再少就整段不显示。
const MIN_SEGMENT: usize = 6;
/// 产品名按编译期形态取（Me 是 StablEdge Me）。
const BRAND: &str = crate::flavor::PRODUCT_NAME;
/// 对话屏左边至少给账号、标题留这么多格，留不出来就不显示「暂时查不到新版本」。
const CHECK_FAILED_LEFT_RESERVE: usize = 24;

/// 品牌：`✦`（ASCII 符号集为 `*`）按运行 / 等你变色 + 粗体名字。
/// 不再画 3×2 像素小图标：6 个像素认不出燕子，见 [`crate::theme::logo::small`]。
fn brand(app: &App) -> Vec<Span<'static>> {
    let theme = app.theme;
    let (px, _) = app.small_logo();
    let style = px_color(&theme, px).map_or(Style::default(), |c| Style::default().fg(c));
    vec![
        Span::raw(" "),
        Span::styled(theme.glyphs().assistant, style),
        Span::raw(" "),
        Span::styled(BRAND, theme.bold(Tone::Strong)),
    ]
}

fn sep(theme: &Theme) -> Span<'static> {
    Span::styled(
        format!("  {}  ", theme.glyphs().vline),
        theme.fg(Tone::BorderDim),
    )
}

/// 画一行状态栏：`left` 段按顺序放，放不下从后往前截；`right` 整段保留。
pub fn bar(
    frame: &mut Frame,
    app: &App,
    area: Rect,
    left: Vec<Vec<Span<'static>>>,
    right: Vec<Span<'static>>,
) {
    let theme = app.theme;
    let w = usize::from(area.width);
    let mut spans = brand(app);
    let budget = w.saturating_sub(spans_width(&right) + 1);
    for segment in left {
        let used = spans_width(&spans) + width(&sep(&theme).content);
        let room = budget.saturating_sub(used);
        if room < MIN_SEGMENT {
            break;
        }
        spans.push(sep(&theme));
        let mut left_room = room;
        for span in segment {
            if left_room == 0 {
                break;
            }
            let text = truncate(&span.content, left_room);
            left_room = left_room.saturating_sub(width(&text));
            spans.push(Span::styled(text, span.style));
        }
    }
    let gap = w.saturating_sub(spans_width(&spans) + spans_width(&right));
    spans.push(Span::raw(" ".repeat(gap)));
    spans.extend(right);
    let style = theme.bg(Tone::Surface);
    frame.render_widget(Paragraph::new(Line::from(spans)).style(style), area);
}

/// 启动屏、登录页的状态栏：`终端版 0.4.6`，右边宿主版本和连接状态。
pub fn startup_bar(frame: &mut Frame, app: &App, area: Rect, state: Vec<Span<'static>>) {
    let theme = app.theme;
    let version = vec![Span::styled(
        t!(
            "tui:status.terminalVersion",
            version = crate::version::app_version()
        ),
        theme.fg(Tone::Muted),
    )];
    let mut right = update_spans(app);
    let hint_at = right.len();
    if !app.host_version.is_empty() {
        let host = t!("tui:status.host", version = app.host_version);
        right.push(Span::styled(host, theme.fg(Tone::Muted)));
        right.push(sep(&theme));
    }
    right.extend(state);
    right.push(Span::raw(" "));
    // 「终端版 0.4.6」紧跟品牌，不加分隔线。
    let mut first = vec![Span::raw("  ")];
    first.extend(version);
    fit::add_check_failed(app, &mut right, hint_at, spans_width(&first), area);
    bar_plain(frame, app, area, first, right);
}

fn bar_plain(
    frame: &mut Frame,
    app: &App,
    area: Rect,
    tail: Vec<Span<'static>>,
    right: Vec<Span<'static>>,
) {
    let theme = app.theme;
    let mut spans = brand(app);
    spans.extend(tail);
    let gap = usize::from(area.width).saturating_sub(spans_width(&spans) + spans_width(&right));
    spans.push(Span::raw(" ".repeat(gap)));
    spans.extend(right);
    frame.render_widget(
        Paragraph::new(Line::from(spans)).style(theme.bg(Tone::Surface)),
        area,
    );
}

/// 对话屏的状态栏。
pub fn chat_bar(frame: &mut Frame, app: &App, area: Rect, model_open: bool) {
    let theme = app.theme;
    let g = theme.glyphs();
    let mut left = Vec::new();
    // 常驻告知在时，左边到它为止（通知数、账号、告知）要保住的段数；放不下时先截模型名。
    let mut priority = 0;
    if !app.account.username.is_empty() {
        let mut who = app.account.shown_name().to_owned();
        if app.account.personal {
            who = format!("{who} · {}", t!("tui:status.personal"));
        } else if !app.account.company.is_empty() {
            who = format!("{who} · {}", app.account.company);
        }
        left.push(vec![Span::styled(who, theme.fg(Tone::Muted))]);
        // 企业内容合规检测选了常驻告知（Q-314 §8）：紧跟账号，`/whoami` 看全文。
        // 合规要求它一直看得见，优先级高于模型名（规划 12-02）。StablEdge Me 没有这一项。
        #[cfg(not(feature = "me"))]
        let mark = crate::team_gate::audit_status_mark(app.account.content_audit.as_ref());
        #[cfg(feature = "me")]
        let mark: Option<String> = None;
        if let Some(mark) = mark {
            priority = 2;
            left.push(vec![Span::styled(mark, theme.fg(Tone::Accent))]);
        }
    }
    if let Some(thread) = &app.thread {
        if let Some(ws) = &thread.workspace {
            left.push(vec![Span::styled(format!("@{ws}"), theme.fg(Tone::Tool))]);
        }
        let title = if thread.title.is_empty() {
            t!("tui:chat.threads.newTitle")
        } else {
            thread.title.clone()
        };
        left.push(vec![Span::styled(title, theme.fg(Tone::Strong))]);
    }
    // 通知中心的待处理 / 未读数和系统通知推来的新待办 / 新消息放最前（窄了左边从后往前截，最后才截到）。
    #[cfg(not(feature = "me"))]
    if let Some((badge, tone)) = app.notice_counts.badge() {
        priority += usize::from(priority > 0);
        left.insert(0, vec![Span::styled(badge, theme.fg(tone))]);
    }
    if let Some(pending) = app.sidebar.notices.summary() {
        priority += usize::from(priority > 0);
        left.insert(0, vec![Span::styled(pending, theme.fg(Tone::Accent))]);
    }
    let mut model = app
        .model
        .clone()
        .unwrap_or_else(|| t!("tui:chat.model.default"));
    if let Some(effort) = &app.effort {
        model = format!("{model} · {}", effort_label(effort));
    }
    let model_tone = if model_open {
        Tone::Accent
    } else {
        Tone::Muted
    };
    let mode_open = matches!(app.overlay, Some(crate::app::Overlay::Mode(_)));
    let mode_tone = if mode_open { Tone::Accent } else { Tone::Muted };
    // 模型前也放一道分隔线：左边标题截断或放满时，不会和模型名连成一串。
    // 会话模式放在模型左边（同图形版输入框底栏的顺序）。
    let mut right = vec![
        sep(&theme),
        Span::styled(app.mode_label(), theme.fg(mode_tone)),
        sep(&theme),
        Span::styled(format!("{model} {}", g.dropdown), theme.fg(model_tone)),
        sep(&theme),
    ];
    // 有手机在线时一个小标记（能力位关着不出现）。
    if let Some(marker) = super::overlays::mobile_marker(app) {
        right.push(marker);
        right.push(sep(&theme));
    }
    right.extend(update_spans(app));
    let hint_at = right.len();
    if app.is_focusing() {
        let active = crate::i18n::t("chat:focus.watch.active");
        right.push(Span::styled(
            format!("{} {active}", g.dot),
            theme.bold(Tone::Accent),
        ));
        right.push(sep(&theme));
    }
    right.push(state_span(app));
    right.push(Span::raw(" "));
    fit::keep_left(app, area, &left, priority, &mut right);
    fit::add_check_failed(app, &mut right, hint_at, CHECK_FAILED_LEFT_RESERVE, area);
    bar(frame, app, area, left, right);
}

/// 更新提示（后面带一道分隔线）：强制更新红色加粗，否则灰字；没有新版为空。
fn update_spans(app: &App) -> Vec<Span<'static>> {
    let Some(notice) = &app.update else {
        return Vec::new();
    };
    let theme = app.theme;
    let span = if notice.force {
        Span::styled(
            format!("{} {}", theme.glyphs().warn, notice.status_text()),
            theme.bold(Tone::Danger),
        )
    } else {
        Span::styled(notice.status_text(), theme.fg(Tone::Muted))
    };
    vec![span, sep(&theme)]
}

/// 右端的状态：`○ 空闲` / `● 运行中` / `! 等你确认` / `? 等你回答` / `✗ 已断开`。
fn state_span(app: &App) -> Span<'static> {
    let theme = app.theme;
    let g = theme.glyphs();
    if app.disconnected {
        return Span::styled(
            format!("{} {}", g.fail, t!("tui:status.disconnected")),
            theme.fg(Tone::Danger),
        );
    }
    match app.prompts.front() {
        Some(crate::hitl::Prompt::Approval(_)) => {
            return Span::styled(
                format!("{} {}", g.warn, t!("tui:status.awaitingApproval")),
                theme.bold(Tone::Warning),
            );
        }
        Some(_) => {
            return Span::styled(
                format!("{} {}", g.ask, t!("tui:status.awaitingAnswer")),
                theme.bold(Tone::Accent),
            );
        }
        None => {}
    }
    if app.turn.is_some() {
        // 左端品牌符号在变色时右边只写静态的「● 运行中」；不动时用 spinner。
        let mark = if theme.animates() {
            g.dot
        } else {
            super::spinner(&theme)
        };
        return Span::styled(
            format!("{mark} {}", t!("tui:common.running")),
            theme.fg(Tone::Accent),
        );
    }
    // 当前对话正在图形版、手机等别处跑一轮（`threads_changed` 的 `turn_started`）。
    if app.sync.busy_elsewhere {
        return Span::styled(
            format!("{} {}", g.dot, t!("tui:status.busyElsewhere")),
            theme.fg(Tone::Accent),
        );
    }
    Span::styled(
        format!("{} {}", g.idle, t!("tui:status.idle")),
        theme.fg(Tone::Muted),
    )
}
