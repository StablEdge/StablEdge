//! 启动屏错误卡片：长说明按宽度折行、卡片跟着加高，整句都看得见（原来卡片写死 4 行，
//! 说明只显示两行、后半截被截掉）。

use std::sync::mpsc;
use std::time::Instant;

use ratatui::backend::TestBackend;
use ratatui::Terminal;

use super::{card_height, card_lines, CARD_BORDERS, CARD_HEIGHT, CARD_WIDTH};
use crate::app::{App, Screen, Splash};
use crate::bridge::Fallback;
use crate::msg::Phase;
use crate::text::width;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::ui::draw;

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
const COLS: u16 = 110;
const ROWS: u16 = 36;
/// 中英混排、带换行的长说明（拉起宿主失败时系统给的错误往往这么长）。
const LONG_REASON: &str = "启动宿主失败：系统找不到指定的文件。 (os error 2)，请确认图形版已经安装，或者用 STABLEDGE_TUI_HOST 指定宿主程序的完整路径。\n路径：C:\\Program Files\\StablEdge\\agent-desktop.exe\n最后一行 tail-marker";

#[test]
fn lines_fit_inside_the_card_and_keep_every_char() {
    let inner = usize::from(CARD_WIDTH - CARD_BORDERS);
    let lines = card_lines(LONG_REASON, CARD_WIDTH);
    assert!(lines.len() > 2, "长说明要折成多行：{lines:?}");
    assert!(lines.iter().all(|line| width(line) <= inner));
    let squash = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    assert_eq!(squash(&lines.concat()), squash(LONG_REASON));
}

#[test]
fn explicit_line_breaks_start_new_lines() {
    let lines = card_lines(LONG_REASON, CARD_WIDTH);
    assert!(lines.iter().any(|line| line.starts_with("路径")));
    assert!(lines.iter().any(|line| line.starts_with("最后一行")));
}

#[test]
fn card_grows_with_the_text_but_never_below_minimum() {
    assert_eq!(card_height(0), CARD_HEIGHT);
    assert_eq!(card_height(1), CARD_HEIGHT);
    assert_eq!(card_height(5), 5 + CARD_BORDERS);
    assert!(card_lines("x", CARD_BORDERS).is_empty());
}

#[test]
fn whole_reason_is_drawn_at_110_columns() {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Splash(Splash {
        phase: Phase::Connecting,
        started: Instant::now(),
        failed: Some(LONG_REASON.to_owned()),
    });
    let mut term = Terminal::new(TestBackend::new(COLS, ROWS)).unwrap();
    term.draw(|frame| draw(frame, &mut app)).unwrap();
    let buf = term.backend().buffer();
    let screen: String = (0..ROWS)
        .flat_map(|y| (0..COLS).map(move |x| (x, y)))
        .map(|(x, y)| buf[(x, y)].symbol().to_owned())
        .collect::<String>()
        .replace(' ', "");
    // 最后一行也画出来了，说明没被截掉。
    assert!(screen.contains("tail-marker"), "{screen}");
}
