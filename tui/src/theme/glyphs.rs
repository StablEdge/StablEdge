//! 三套符号表（设计稿 §7）。组件只取这里的名字，不在各处写死字符。
//! basic / ascii 只用 ASCII（框线也是 `+ - |`）：老控制台把 │ ─ · 这类歧义宽度字符画成两格。
//! 文案和宿主送来的文字里还会有这类字符，非 full 档在出帧前统一折成 ASCII（`ui::ascii_fold`）。

use ratatui::symbols::border;
use ratatui::widgets::BorderType;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GlyphSet {
    /// Windows Terminal、macOS / Linux 图形终端。
    Full,
    /// 老控制台窗口（conhost）：字体没有 ✓ ✦ ⠹ 这类字，歧义宽度字符画成两格。
    Basic,
    /// 最保守：Linux 文字控制台。字符和 basic 相同，单独留档便于以后再分开。
    Ascii,
    /// 确认是 Linux 内核虚拟终端、读到了字体覆盖（`term::vt`）：符号表用 full，出帧前逐格
    /// 查字体，画不了的按替代表换（`theme::substitutes`、`ui::vt_cells`）。不画像素 logo。
    Console,
}

pub struct Glyphs {
    pub user: &'static str,
    pub assistant: &'static str,
    pub thinking: &'static str,
    pub ok: &'static str,
    pub fail: &'static str,
    pub warn: &'static str,
    pub ask: &'static str,
    pub spinner: &'static [&'static str],
    pub expand: &'static str,
    pub dropdown: &'static str,
    pub radio_on: &'static str,
    pub radio_off: &'static str,
    pub check_on: &'static str,
    pub check_off: &'static str,
    pub bar: &'static str,
    pub bullet: &'static str,
    pub result: &'static str,
    pub chip_l: &'static str,
    pub chip_r: &'static str,
    // 登录冷却的进度条：只有团队版有登录页（StablEdge Me 不编）。
    #[cfg(not(feature = "me"))]
    pub gauge_full: &'static str,
    #[cfg(not(feature = "me"))]
    pub gauge_empty: &'static str,
    pub hline: &'static str,
    pub vline: &'static str,
    pub file: &'static str,
    pub todo: &'static str,
    pub todo_active: &'static str,
    pub todo_pending: &'static str,
    pub subagent: &'static str,
    pub retract: &'static str,
    pub dot: &'static str,
    pub idle: &'static str,
    pub ellipsis: &'static str,
    pub down: &'static str,
    pub arrows_ud: &'static str,
    pub arrows_lr: &'static str,
    /// 专注自动轮的开头标记。
    pub auto_turn: &'static str,
}

const ASCII_BORDER: border::Set = border::Set {
    top_left: "+",
    top_right: "+",
    bottom_left: "+",
    bottom_right: "+",
    vertical_left: "|",
    vertical_right: "|",
    horizontal_top: "-",
    horizontal_bottom: "-",
};

const FULL: Glyphs = Glyphs {
    user: "›",
    assistant: "✦",
    thinking: "✧",
    ok: "✓",
    fail: "✗",
    warn: "!",
    ask: "?",
    spinner: &["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
    expand: "▸",
    dropdown: "▾",
    radio_on: "●",
    radio_off: "○",
    check_on: "■",
    check_off: "□",
    bar: "▌",
    bullet: "•",
    result: "└",
    chip_l: "⟦",
    chip_r: "⟧",
    #[cfg(not(feature = "me"))]
    gauge_full: "━",
    #[cfg(not(feature = "me"))]
    gauge_empty: "─",
    hline: "─",
    vline: "│",
    file: "◇",
    todo: "≡",
    todo_active: "▸",
    todo_pending: "○",
    subagent: "◈",
    retract: "↺",
    dot: "●",
    idle: "○",
    ellipsis: "…",
    down: "↓",
    arrows_ud: "↑↓",
    arrows_lr: "←→",
    auto_turn: "⟳",
};

const BASIC: Glyphs = Glyphs {
    user: ">",
    assistant: "*",
    thinking: "~",
    ok: "+",
    fail: "x",
    warn: "!",
    ask: "?",
    spinner: &["-", "\\", "|", "/"],
    expand: ">",
    dropdown: "v",
    radio_on: "(*)",
    radio_off: "( )",
    check_on: "[x]",
    check_off: "[ ]",
    bar: "|",
    bullet: "-",
    result: "`-",
    chip_l: "[",
    chip_r: "]",
    #[cfg(not(feature = "me"))]
    gauge_full: "#",
    #[cfg(not(feature = "me"))]
    gauge_empty: "-",
    hline: "-",
    vline: "|",
    file: "o",
    todo: "=",
    todo_active: ">",
    todo_pending: "o",
    subagent: "@",
    retract: "<",
    dot: "*",
    idle: "o",
    ellipsis: "...",
    down: "v",
    arrows_ud: "Up/Dn",
    arrows_lr: "<-/->",
    auto_turn: ">>",
};

impl GlyphSet {
    pub fn glyphs(self) -> &'static Glyphs {
        match self {
            Self::Full | Self::Console => &FULL,
            Self::Basic | Self::Ascii => &BASIC,
        }
    }

    /// 框线：full 圆角，basic / ascii 用 `+ - |`；console 用直角 `┌ ┐ └ ┘`（控制台字体的圆角
    /// 点阵又小又歪，像个 `r`），字体没有的角和线出帧前再换。
    pub fn border(self) -> (BorderType, Option<border::Set<'static>>) {
        match self {
            Self::Full => (BorderType::Rounded, None),
            Self::Console => (BorderType::Plain, None),
            Self::Basic | Self::Ascii => (BorderType::Plain, Some(ASCII_BORDER)),
        }
    }

    /// spinner 每帧多久（basic / ascii 慢一点）。
    pub fn spinner_ms(self) -> u64 {
        match self {
            Self::Full => 100,
            _ => 150,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn basic_and_ascii_lines_and_borders_are_ascii() {
        for set in [GlyphSet::Basic, GlyphSet::Ascii] {
            let g = set.glyphs();
            for s in [g.bar, g.hline, g.vline, g.result, g.bullet, g.ellipsis] {
                assert!(s.is_ascii(), "{set:?} {s}");
            }
            let (_, border) = set.border();
            let b = border.expect("basic / ascii 自带框线字符");
            for s in [b.top_left, b.top_right, b.bottom_left, b.bottom_right] {
                assert!(s.is_ascii(), "{set:?} {s}");
            }
            for s in [b.vertical_left, b.horizontal_top] {
                assert!(s.is_ascii(), "{set:?} {s}");
            }
        }
        assert!(GlyphSet::Full.border().1.is_none());
        assert_eq!(GlyphSet::Console.border(), (BorderType::Plain, None));
    }
}
