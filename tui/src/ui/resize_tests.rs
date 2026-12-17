//! 窗口缩放：任何尺寸都不 panic；太小时只有正中一行提示；大 → 小 → 大之后画面和直接按
//! 最终大小画的一样。用 `TestBackend`，不碰真终端。

use std::sync::mpsc;
use std::time::Instant;

use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::layout::{Rect, Size};
use ratatui::text::Line;
use ratatui::widgets::Widget;
use ratatui::{Terminal, TerminalOptions, Viewport};
use unicode_width::UnicodeWidthStr;

use super::pixel::PixelLogo;
use super::{draw, MIN_COLS, MIN_ROWS};
use crate::app::{App, ModePicker, Overlay, Screen, Splash};
use crate::bridge::Fallback;
use crate::models::{ModelItem, ModelPicker};
use crate::msg::Phase;
use crate::slash::SlashMenu;
#[cfg(not(feature = "me"))]
use crate::team_gate::{LoginForm, SessionDays};
use crate::term;
use crate::theme::logo::{self, BIG_H, BIG_W};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

/// 关掉动效的渲染档（正常显示）。
const STILL: RenderProfile = RenderProfile {
    legacy: false,
    reduce_motion: true,
    wide_ambiguous: false,
};
/// 能画像素 logo 的主题（Windows Terminal 那一档）：越界写格子的老问题就出在这条路上。
const PIXELS: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: STILL,
};
/// 不画像素、出帧前折 ASCII 的那一档。
const BASIC: Theme = Theme {
    glyph_set: GlyphSet::Basic,
    ..PIXELS
};
/// 老式控制台的兼容显示（`RenderProfile::legacy`）：每格按保守宽度检查、线框 ASCII。
const CONHOST: Theme = Theme {
    profile: RenderProfile {
        legacy: true,
        wide_ambiguous: true,
        ..STILL
    },
    ..BASIC
};
/// 每条用例都跑一遍的主题。
const THEMES: [Theme; 3] = [PIXELS, BASIC, CONHOST];

/// 拖动窗口途中会经过的尺寸：0、1 格、很扁、差一列、差一行、刚好够、一行宽条、常见、超大。
const SIZES: [(u16, u16); 9] = [
    (0, 0),
    (1, 1),
    (10, 3),
    (MIN_COLS - 1, MIN_ROWS),
    (MIN_COLS, MIN_ROWS - 1),
    (MIN_COLS, MIN_ROWS),
    (200, 1),
    (120, 40),
    (400, 200),
];
/// 够大以后再逐行扫一遍的宽度：最窄、常见、正文限宽的分界两侧。
const SWEEP_COLS: [u16; 5] = [MIN_COLS, 61, 80, 139, 141];
const SWEEP_MAX_ROWS: u16 = 24;

fn blank_app(theme: Theme) -> App {
    App::new(None, theme, mpsc::channel(), Fallback::Fail)
}

fn transcript() -> Vec<Block> {
    vec![
        Block::User("帮我看看这个仓库".to_owned()),
        Block::Assistant {
            text: "好的。\n\n- 第一点 **加粗**\n- 第二点 `code`\n\n```rust\nfn main() {}\n```"
                .to_owned(),
            iteration: "1".to_owned(),
        },
        Block::Notice("已切换模型".to_owned()),
        Block::Warn("有一项不可用".to_owned()),
        Block::Error {
            title: "没办成".to_owned(),
            message: "连接超时 ".repeat(20),
        },
        Block::Divider("新对话".to_owned()),
        // `/threads` 的输出（对话列表）。
        Block::Lines(vec![
            Line::from("  1. 第一条对话 · 刚刚"),
            Line::from("  2. a very long thread title ".repeat(8)),
        ]),
    ]
}

fn picker() -> ModelPicker {
    let item = |key: &str, efforts: &[&str]| ModelItem {
        key: key.to_owned(),
        name: key.to_owned(),
        description: "test model ".repeat(6),
        efforts: efforts.iter().map(|e| (*e).to_owned()).collect(),
        ..ModelItem::default()
    };
    ModelPicker {
        items: vec![
            item("alpha", &["low", "high"]),
            item("beta", &[]),
            item("gamma-with-a-rather-long-model-name", &["medium"]),
        ],
        filter: String::new(),
        cursor: 0,
        effort: 0,
        current: Some("alpha".to_owned()),
    }
}

fn chat(theme: Theme, overlay: Option<Overlay>) -> App {
    let mut app = blank_app(theme);
    app.screen = Screen::Chat;
    for block in transcript() {
        app.transcript.push(block);
    }
    app.overlay = overlay;
    app
}

/// 每一屏、每个浮层各一个。
fn every_screen(theme: Theme) -> Vec<App> {
    let mut failed = blank_app(theme);
    failed.screen = Screen::Splash(Splash {
        phase: Phase::Connecting,
        started: Instant::now(),
        failed: Some("connection refused ".repeat(10)),
    });
    let slash = SlashMenu {
        tab: 0,
        cursor: 0,
        line_start: true,
        filter: String::new(),
    };
    #[cfg_attr(feature = "me", allow(unused_mut))]
    let mut screens = vec![
        blank_app(theme),
        failed,
        chat(theme, None),
        chat(theme, Some(Overlay::Slash(slash))),
        chat(theme, Some(Overlay::Model(picker()))),
        chat(theme, Some(Overlay::Mode(ModePicker { cursor: 0 }))),
        chat(theme, Some(Overlay::Help)),
    ];
    // 登录页只有团队版有。
    #[cfg(not(feature = "me"))]
    {
        let mut login = blank_app(theme);
        login.screen = Screen::login(LoginForm::new(false, SessionDays::default()));
        screens.push(login);
    }
    screens
}

fn render(app: &mut App, w: u16, h: u16) -> Buffer {
    let mut term = Terminal::new(TestBackend::new(w, h)).unwrap();
    term.draw(|frame| draw(frame, app)).unwrap();
    term.backend().buffer().clone()
}

/// 有字的行（不是整行空格的）。
fn non_blank_rows(buf: &Buffer) -> Vec<u16> {
    let area = buf.area;
    (area.top()..area.bottom())
        .filter(|&y| (area.left()..area.right()).any(|x| !buf[(x, y)].symbol().trim().is_empty()))
        .collect()
}

#[test]
fn no_size_panics_on_any_screen() {
    for theme in THEMES {
        for mut app in every_screen(theme) {
            for (w, h) in SIZES {
                render(&mut app, w, h);
            }
        }
    }
}

#[test]
fn every_usable_height_renders() {
    for theme in THEMES {
        for mut app in every_screen(theme) {
            for w in SWEEP_COLS {
                for h in MIN_ROWS..=SWEEP_MAX_ROWS {
                    render(&mut app, w, h);
                }
            }
        }
    }
}

#[test]
fn too_small_shows_one_centered_line() {
    let cases = [
        (MIN_COLS - 1, MIN_ROWS),
        (MIN_COLS, MIN_ROWS - 1),
        (10, 3),
        (1, 1),
        (200, 1),
    ];
    for theme in [PIXELS, BASIC] {
        for mut app in every_screen(theme) {
            for (w, h) in cases {
                let buf = render(&mut app, w, h);
                assert_eq!(non_blank_rows(&buf), vec![h / 2], "{w}x{h}");
            }
            assert!(non_blank_rows(&render(&mut app, 0, 0)).is_empty());
        }
    }
}

/// 兼容显示下「窗口太小」照样优先、只占正中一行，歧义宽度符号（×）已折成 ASCII。
/// 1×1 不在里面：唯一一格就是右下角，兼容显示总把它留空（防整屏上滚）。
#[test]
fn too_small_in_conhost_mode_is_one_plain_line() {
    let cases = [
        (MIN_COLS - 1, MIN_ROWS),
        (MIN_COLS, MIN_ROWS - 1),
        (10, 3),
        (200, 1),
    ];
    for mut app in every_screen(CONHOST) {
        for (w, h) in cases {
            let buf = render(&mut app, w, h);
            assert_eq!(non_blank_rows(&buf), vec![h / 2], "{w}x{h}");
            for cell in buf.content.iter() {
                let symbol = cell.symbol();
                assert!(symbol.is_ascii() || symbol.width() == 2, "{symbol:?}");
            }
        }
        assert!(non_blank_rows(&render(&mut app, 0, 0)).is_empty());
    }
}

#[test]
fn shrink_then_grow_matches_a_fresh_frame() {
    let path = [
        Size::new(120, 40),
        Size::new(MIN_COLS, MIN_ROWS),
        Size::new(30, 5),
        Size::new(0, 0),
        Size::new(100, 30),
    ];
    let start = path[0];
    let options = TerminalOptions {
        viewport: Viewport::Fixed(term::full(start)),
    };
    let backend = TestBackend::new(start.width, start.height);
    let mut terminal = Terminal::with_options(backend, options).unwrap();
    let mut app = chat(PIXELS, None);
    for size in path {
        terminal.backend_mut().resize(size.width, size.height);
        term::fit(&mut terminal, size).unwrap();
        terminal.draw(|frame| draw(frame, &mut app)).unwrap();
    }
    let last = path[path.len() - 1];
    let fresh = render(&mut chat(PIXELS, None), last.width, last.height);
    assert_eq!(terminal.backend().buffer(), &fresh);
}

#[test]
fn pixel_logo_skips_cells_outside_the_buffer() {
    let grid = logo::still(false);
    for (w, h) in [(0, 0), (5, 1), (BIG_W, BIG_H / 2)] {
        let mut buf = Buffer::empty(Rect::new(0, 0, w, h));
        let widget = PixelLogo {
            grid: &grid,
            theme: PIXELS,
            base: None,
        };
        widget.render(Rect::new(2, 1, BIG_W, BIG_H), &mut buf);
    }
}
