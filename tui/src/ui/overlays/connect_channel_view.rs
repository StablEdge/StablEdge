//! 连接中心两页的内容：
//! - 总览：各平台（类别、可不可用、已连身份、绑定数、读失败）；
//! - 渠道：总开关状态、连接器、各账号（启停、权限、模型、凭据录没录、能不能扫码、收消息的问题、
//!   删除确认）、待审对象（类型、敲门次数）、「+ 新建账号」。
//!
//! 两页底下都有一行「任务同步见 /sync」（这里不做同步）。

use ratatui::text::{Line, Span};

use super::connect_panel::{check, permission_label, row, styled, PAD, SEP};
use super::mobile_panel::note;
use super::spread;
use crate::connect::center::{Center, ChannelRow, Tab};
use crate::connect::channels::{Account, Channels, Peer, Platform};
use crate::i18n::{t, tf};
use crate::text::truncate;
use crate::theme::{Theme, Tone};

/// 平台名 / 账号一栏最多多宽（显示格数）。
const NAME_COL: usize = 28;
/// 几个身份、几个错误码之间。
const LIST_SEP: &str = ", ";

type Lines = Vec<Line<'static>>;

/// 返回各行和光标所在项的最后一行。
pub(super) fn lines(theme: &Theme, center: &Center, w: usize) -> (Lines, usize) {
    let mut out = vec![tabs(theme, center.tab), Line::default()];
    let focus = match center.tab {
        Tab::Overview => {
            overview(theme, center, w, &mut out);
            0
        }
        Tab::Channels => channels(theme, center, w, &mut out),
    };
    out.push(Line::default());
    out.extend(note(theme, &t("tui:connect.syncHint"), Tone::Subtle, w));
    (out, focus)
}

fn tabs(theme: &Theme, tab: Tab) -> Line<'static> {
    let item = |key: &str, on: bool| {
        let text = format!(" {} ", t(key));
        if on {
            Span::styled(text, theme.badge(Tone::Accent, Tone::OnAccent))
        } else {
            styled(text, theme, Tone::Muted)
        }
    };
    Line::from(vec![
        Span::raw(PAD),
        item("tui:connect.tab.overview", tab == Tab::Overview),
        Span::raw(" "),
        item("tui:connect.tab.channels", tab == Tab::Channels),
    ])
}

fn overview(theme: &Theme, center: &Center, w: usize, out: &mut Lines) {
    if let Some(error) = &center.overview_error {
        return out.extend(note(theme, error, Tone::Danger, w));
    }
    if center.overview.is_empty() {
        return out.extend(note(
            theme,
            &t("tui:connect.overview.empty"),
            Tone::Subtle,
            w,
        ));
    }
    for platform in &center.overview {
        platform_lines(theme, platform, w, out);
    }
}

fn platform_lines(theme: &Theme, p: &Platform, w: usize, out: &mut Lines) {
    let (tone, key) = if p.available {
        (Tone::Success, "tui:connect.overview.available")
    } else {
        (Tone::Subtle, "tui:connect.overview.unavailable")
    };
    let mut left = vec![
        Span::raw(PAD),
        Span::styled(truncate(&p.platform, NAME_COL), theme.bold(Tone::Strong)),
    ];
    if !p.category.is_empty() {
        left.push(styled(format!("{SEP}{}", p.category), theme, Tone::Muted));
    }
    let right = vec![
        styled(theme.glyphs().dot, theme, tone),
        Span::raw(" "),
        styled(t(key), theme, tone),
        Span::raw(" "),
    ];
    out.push(spread(left, right, w));
    if !p.identities.is_empty() {
        let names = p.identities.join(LIST_SEP);
        let text = tf("tui:connect.overview.identities", &[("names", &names)]);
        out.extend(note(theme, &text, Tone::Muted, w));
    }
    if p.bindings > 0 {
        let count = p.bindings.to_string();
        let text = tf("tui:connect.overview.bindings", &[("count", &count)]);
        out.extend(note(theme, &text, Tone::Muted, w));
    }
    if p.read_failed {
        out.extend(note(
            theme,
            &t("tui:connect.overview.readFailed"),
            Tone::Warning,
            w,
        ));
    }
}

fn header(theme: &Theme, key: &str) -> Line<'static> {
    Line::from(vec![
        Span::raw(PAD),
        Span::styled(t(key), theme.bold(Tone::Muted)),
    ])
}

fn channels(theme: &Theme, center: &Center, w: usize, out: &mut Lines) -> usize {
    let Some(channels) = &center.channels else {
        out.extend(note(
            theme,
            &t("tui:connect.channel.notLoaded"),
            Tone::Subtle,
            w,
        ));
        return 0;
    };
    if !channels.enabled {
        out.extend(note(theme, &t("tui:connect.channel.off"), Tone::Warning, w));
    }
    let mut focus = 0;
    for (i, at) in center.rows().into_iter().enumerate() {
        let here = center.cursor == i;
        match at {
            ChannelRow::Connector => connector_lines(theme, channels, here, w, out),
            ChannelRow::Account(a) => {
                if a == 0 {
                    out.push(Line::default());
                    out.push(header(theme, "tui:connect.channel.accounts"));
                }
                account_lines(theme, center, &channels.accounts[a], here, w, out);
            }
            ChannelRow::Peer(p) => {
                if p == 0 {
                    out.push(Line::default());
                    out.push(header(theme, "tui:connect.channel.peers"));
                }
                out.push(peer_line(theme, &center.peers[p], here, w));
            }
            ChannelRow::CreateNew => {
                if channels.accounts.is_empty() {
                    out.push(Line::default());
                    out.push(header(theme, "tui:connect.channel.accounts"));
                    out.extend(note(
                        theme,
                        &t("tui:connect.channel.noAccounts"),
                        Tone::Subtle,
                        w,
                    ));
                }
                out.push(Line::default());
                let left = vec![Span::styled(
                    format!("+ {}", t("tui:connect.channel.createNew")),
                    theme.bold(Tone::Accent),
                )];
                out.push(row(theme, here, left, Vec::new(), w));
            }
        }
        if here {
            focus = out.len() - 1;
        }
    }
    focus
}

fn connector_lines(theme: &Theme, channels: &Channels, here: bool, w: usize, out: &mut Lines) {
    let c = &channels.connector;
    let (tone, key) = if c.running {
        (Tone::Success, "tui:common.running")
    } else {
        (Tone::Subtle, "tui:connect.channel.stopped")
    };
    let left = vec![Span::styled(
        t("tui:connect.channel.connector"),
        theme.bold(Tone::Strong),
    )];
    let mut right = vec![
        styled(theme.glyphs().dot, theme, tone),
        Span::raw(" "),
        styled(t(key), theme, tone),
    ];
    if !c.state.is_empty() {
        right.push(styled(format!("{SEP}{}", c.state), theme, Tone::Muted));
    }
    right.push(Span::raw(" "));
    out.push(row(theme, here, left, right, w));
    if !c.error_code.is_empty() {
        let text = tf(
            "tui:connect.channel.connectorError",
            &[("code", &c.error_code)],
        );
        out.extend(note(theme, &text, Tone::Danger, w));
    }
}

fn account_lines(
    theme: &Theme,
    center: &Center,
    a: &Account,
    here: bool,
    w: usize,
    out: &mut Lines,
) {
    let left = vec![
        check(theme, a.enabled),
        Span::raw(" "),
        Span::styled(truncate(&a.id, NAME_COL), theme.bold(Tone::Strong)),
        styled(format!("{SEP}{}", a.provider), theme, Tone::Muted),
    ];
    let mut right = vec![styled(permission_label(&a.permission), theme, Tone::Muted)];
    if a.qr_login {
        let tag = format!("{SEP}{}", t("tui:connect.wizard.viaQr"));
        right.push(styled(tag, theme, Tone::Subtle));
    }
    right.push(Span::raw(" "));
    out.push(row(theme, here, left, right, w));
    let model = if a.model_key.is_empty() {
        t("tui:connect.channel.defaultModel")
    } else {
        tf("tui:connect.channel.model", &[("model", &a.model_key)])
    };
    out.extend(note(theme, &model, Tone::Subtle, w));
    if !a.secret_present {
        out.extend(note(
            theme,
            &t("tui:connect.channel.noSecret"),
            Tone::Warning,
            w,
        ));
    }
    if !a.inbound.is_empty() {
        let codes = a.inbound.join(LIST_SEP);
        let text = tf("tui:connect.channel.inbound", &[("codes", &codes)]);
        out.extend(note(theme, &text, Tone::Warning, w));
    }
    let deleting = center
        .confirm_delete
        .as_ref()
        .is_some_and(|(provider, id)| *provider == a.provider && *id == a.id);
    if deleting {
        let text = tf("tui:connect.channel.deleteTitle", &[("id", &a.id)]);
        out.extend(note(theme, &text, Tone::Danger, w));
    }
}

fn peer_line(theme: &Theme, peer: &Peer, here: bool, w: usize) -> Line<'static> {
    let mut left = vec![Span::styled(
        truncate(&peer.peer_id, NAME_COL),
        theme.bold(Tone::Strong),
    )];
    if !peer.peer_type.is_empty() {
        left.push(styled(
            format!("{SEP}{}", peer.peer_type),
            theme,
            Tone::Muted,
        ));
    }
    let via = format!("{SEP}{}{SEP}{}", peer.provider, peer.account_id);
    left.push(styled(via, theme, Tone::Subtle));
    let attempts = peer.attempts.to_string();
    let right = vec![
        styled(
            tf("tui:connect.channel.attempts", &[("count", &attempts)]),
            theme,
            Tone::Muted,
        ),
        Span::raw(" "),
    ];
    row(theme, here, left, right, w)
}
