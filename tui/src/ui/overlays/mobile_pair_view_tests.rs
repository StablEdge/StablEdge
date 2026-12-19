use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Color;
use ratatui::Terminal;

use super::{draw_pairing, CODE_ONLY_KEY, TOO_SMALL_KEY};
use crate::i18n::tf;
use crate::mobile::Pairing;
use crate::term::hyperlink::Link;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};
/// 现在的长期配对链接按 L 档编出来的边长（版本 12）。
const SIDE: usize = 65;
const URI: &str = "stabledge-companion://pair?v=3&x=1";
const WHITE: Color = Color::Rgb(255, 255, 255);

fn pairing() -> Pairing {
    let mut modules = vec![vec![false; SIDE]; SIDE];
    modules[0][0] = true;
    Pairing {
        uri: URI.to_owned(),
        modules,
        // 长期码：远到不倒计时（写 0 就是早过期了，底下那行会变成「已过期」）。
        expires_at: i64::MAX,
        hosts: Vec::new(),
        port: 0,
        relay_url: None,
    }
}

fn render(w: u16, h: u16) -> Buffer {
    render_in(w, h, |area| area, true)
}

/// 面板里面是 `inner(整屏)`；`full` 为假时不许整屏只画码（手机确认卡开着）。
fn render_in(w: u16, h: u16, inner: impl Fn(Rect) -> Rect, full: bool) -> Buffer {
    render_links(w, h, inner, full).0
}

/// 同上，连同配对链接画在哪。
fn render_links(w: u16, h: u16, inner: impl Fn(Rect) -> Rect, full: bool) -> (Buffer, Vec<Link>) {
    let mut term = Terminal::new(TestBackend::new(w, h)).expect("测试终端");
    let pairing = pairing();
    let mut links = Vec::new();
    term.draw(|frame| {
        let area = frame.area();
        links = draw_pairing(frame, &THEME, &pairing, inner(area), full.then_some(area));
    })
    .expect("画得出来");
    (term.backend().buffer().clone(), links)
}

/// 面板外框、状态栏和输入框大约占掉的地方。
fn panel(area: Rect) -> Rect {
    Rect::new(
        2,
        2,
        area.width.saturating_sub(4),
        area.height.saturating_sub(8),
    )
}

/// 去掉空白后的整屏文字（折行不影响比对）。
fn squeezed(buf: &Buffer) -> String {
    buf.content
        .iter()
        .map(|c| c.symbol())
        .collect::<String>()
        .split_whitespace()
        .collect()
}

fn squeeze(text: &str) -> String {
    text.split_whitespace().collect()
}

#[test]
fn wide_window_puts_text_beside_the_code() {
    let buf = render(140, 45);
    // 静区是写死的白底，从左边空一格起。
    assert_eq!(buf[(1, 0)].bg, WHITE);
    assert_ne!(buf[(0, 0)].bg, WHITE);
    // 右边的文字一直排到备用链接。
    assert!(squeezed(&buf).contains(URI));
}

#[test]
fn narrow_window_stacks_text_under_the_code() {
    // 右边放不下 24 列文字，但码本身放得下：码在上，备用链接在下。
    let buf = render(90, 48);
    assert_eq!(buf[(1, 0)].bg, WHITE);
    let below: String = (37..48)
        .flat_map(|y| (0..90).map(move |x| (x, y)))
        .map(|p| buf[p].symbol().to_owned())
        .collect();
    assert!(squeeze(&below).contains(URI));
}

#[test]
fn small_window_asks_for_a_computed_size_instead_of_a_bare_link() {
    let buf = render(80, 30);
    // 不画码。
    assert!(buf.content.iter().all(|c| c.bg != WHITE));
    // 整屏只画码、静区 2 也要 69 × 35。
    let hint = tf(
        TOO_SMALL_KEY,
        &[
            ("cols", "69"),
            ("rows", "35"),
            ("width", "80"),
            ("height", "30"),
        ],
    );
    let screen = squeezed(&buf);
    assert!(screen.contains(&squeeze(&hint)), "{screen}");
    assert!(screen.contains(URI));
}

#[test]
fn code_alone_takes_the_whole_screen_when_the_panel_is_too_small() {
    // 面板里 96 × 28 放不下，整屏 100 × 36 放得下 69 × 35（横向居中），还剩一行说明。
    let buf = render_in(100, 36, panel, true);
    assert_ne!(buf[(14, 0)].bg, WHITE);
    assert_eq!(buf[(15, 0)].bg, WHITE);
    assert_eq!(buf[(83, 34)].bg, WHITE);
    let last: String = (0..100).map(|x| buf[(x, 35)].symbol().to_owned()).collect();
    let expiry = crate::i18n::t("kb:channel.mobile.qrNoExpiry");
    let line = tf(CODE_ONLY_KEY, &[("expiry", &expiry)]);
    assert_eq!(squeeze(&last), squeeze(&line));
    // 刚好 69 × 35：只有码。
    assert_eq!(render_in(69, 35, panel, true)[(0, 34)].bg, WHITE);
    // 确认卡开着时不整屏画，只给提示。
    let buf = render_in(70, 36, panel, false);
    assert!(buf.content.iter().all(|c| c.bg != WHITE));
}

#[test]
fn link_rows_sit_on_the_drawn_uri() {
    // 第 1 档（右栏窄，链接折成几行）和第 4 档都返回链接的屏幕位置。
    for (w, h) in [(100, 45), (80, 30)] {
        let (buf, links) = render_links(w, h, |area| area, true);
        assert!(!links.is_empty(), "{w}x{h}");
        let joined: String = links.iter().map(|l| l.text.as_str()).collect();
        assert_eq!(joined, URI, "{w}x{h}");
        for link in &links {
            assert_eq!(link.url, URI);
            let drawn: String = (0..link.text.chars().count())
                .map(|i| {
                    buf[(link.x + u16::try_from(i).unwrap(), link.y)]
                        .symbol()
                        .to_owned()
                })
                .collect();
            assert_eq!(drawn, link.text);
        }
    }
    // 整屏只画码时没有链接。
    assert!(render_links(100, 36, panel, true).1.is_empty());
}

#[test]
fn enlarging_the_window_brings_the_code_back() {
    assert!(render(80, 30).content.iter().all(|c| c.bg != WHITE));
    assert_eq!(render(80, 40)[(1, 0)].bg, WHITE);
}
