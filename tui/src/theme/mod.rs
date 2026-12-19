//! 配色、色深、符号集、动效开关集中在这里（设计稿 §6、§7、§15）。
//! 界面代码只认 [`Tone`] 和 [`Glyphs`]，不写色值和具体字符；换稿只改这个模块。
//! 环境变量只在 [`Theme::detect`] 里读一次。

pub mod glyphs;
pub mod logo;
mod palette;
mod profile;
pub mod substitutes;
mod vt;

use ratatui::style::{Color, Modifier, Style};
use ratatui::widgets::Block;

pub use glyphs::{GlyphSet, Glyphs};
pub use palette::Tone;
pub use profile::RenderProfile;

use crate::term::console_kind::Console;

const NO_COLOR_ENV: &str = "NO_COLOR";
const COLORTERM_ENV: &str = "COLORTERM";
const TERM_ENV: &str = "TERM";
const TERM_PROGRAM_ENV: &str = "TERM_PROGRAM";
const COLORFGBG_ENV: &str = "COLORFGBG";
const WT_SESSION_ENV: &str = "WT_SESSION";
const COLOR_ENV: &str = "STABLEDGE_TUI_COLOR";
const THEME_ENV: &str = "STABLEDGE_TUI_THEME";
const GLYPHS_ENV: &str = "STABLEDGE_TUI_GLYPHS";
const REDUCED_MOTION_ENV: &str = "STABLEDGE_TUI_REDUCED_MOTION";
/// 报真彩色的终端程序（`TERM_PROGRAM`）。
const TRUECOLOR_PROGRAMS: [&str; 3] = ["iTerm.app", "WezTerm", "vscode"];
/// `COLORFGBG` 里表示浅色背景的色号（白 / 亮白）。
const LIGHT_BACKGROUNDS: [&str; 2] = ["7", "15"];

/// 终端能显示的色深。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Depth {
    True,
    Ansi256,
    Ansi16,
    /// `NO_COLOR`：不输出颜色，只留粗体、反显、下划线。
    Mono,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Theme {
    pub depth: Depth,
    pub light: bool,
    pub glyph_set: GlyphSet,
    /// 渲染档：兼容显示、动效开关。
    pub profile: RenderProfile,
}

impl Theme {
    /// 读环境变量；确认是 Linux 纯文字控制台时再按 [`Theme::with_vt`] 收紧。
    pub fn detect() -> Self {
        let var = |key: &str| std::env::var(key).ok();
        let glyphs_forced = var(GLYPHS_ENV).is_some_and(|v| !v.is_empty());
        let vt = crate::term::vt::font().is_some();
        Self::from_env(var, cfg!(windows)).with_vt(vt, glyphs_forced)
    }

    fn from_env(var: impl Fn(&str) -> Option<String>, windows: bool) -> Self {
        let term = var(TERM_ENV);
        let wt = var(WT_SESSION_ENV).is_some();
        let program = var(TERM_PROGRAM_ENV).unwrap_or_default();
        let forced = var(COLOR_ENV).unwrap_or_default();
        let depth = match forced.as_str() {
            "truecolor" => Depth::True,
            "256" => Depth::Ansi256,
            "16" => Depth::Ansi16,
            "none" => Depth::Mono,
            _ if var(NO_COLOR_ENV).is_some_and(|v| !v.is_empty()) => Depth::Mono,
            _ if term.as_deref() == Some("dumb") => Depth::Mono,
            _ if var(COLORTERM_ENV).is_some_and(|v| v == "truecolor" || v == "24bit")
                || wt
                || TRUECOLOR_PROGRAMS.contains(&program.as_str()) =>
            {
                Depth::True
            }
            _ if term.as_deref() == Some("linux") => Depth::Ansi16,
            _ => Depth::Ansi256,
        };
        let light = match var(THEME_ENV).as_deref() {
            Some("light") => true,
            Some("dark") => false,
            _ => var(COLORFGBG_ENV)
                .and_then(|v| v.rsplit(';').next().map(str::to_owned))
                .is_some_and(|bg| LIGHT_BACKGROUNDS.contains(&bg.as_str())),
        };
        let glyph_set = match var(GLYPHS_ENV).as_deref() {
            Some("full") => GlyphSet::Full,
            Some("basic") => GlyphSet::Basic,
            Some("ascii") => GlyphSet::Ascii,
            _ if term.as_deref() == Some("linux") => GlyphSet::Ascii,
            _ if windows && !wt => GlyphSet::Basic,
            _ => GlyphSet::Full,
        };
        Self {
            depth,
            light,
            glyph_set,
            profile: RenderProfile {
                reduce_motion: var(REDUCED_MOTION_ENV).is_some_and(|v| v == "1"),
                ..RenderProfile::default()
            },
        }
    }

    /// 按控制台类型定渲染档：老式控制台走兼容显示，符号集至少退到 basic（线框、分隔线全是
    /// ASCII）；`STABLEDGE_TUI_GLYPHS=full` 在这里不生效，要正常显示请用 `STABLEDGE_TUI_RENDER=modern`。
    pub fn with_console(mut self, console: Console) -> Self {
        self.profile.legacy = console.is_legacy();
        self.profile.wide_ambiguous = console.is_legacy() && console.wide_ambiguous;
        if self.profile.ascii_frames() && self.glyph_set == GlyphSet::Full {
            self.glyph_set = GlyphSet::Basic;
        }
        self
    }

    /// 动效总开关（见 [`RenderProfile::motion_enabled`]）。
    pub fn motion_enabled(&self) -> bool {
        self.profile.motion_enabled()
    }

    pub fn glyphs(&self) -> &'static Glyphs {
        self.glyph_set.glyphs()
    }

    /// 能不能用半块字符画像素 logo。老控制台窗口配中文字体时把 ▀ ▄ 画成全宽会花屏，
    /// 所以只在 full 符号集下画；其余退成文字。
    pub fn pixels(&self) -> bool {
        self.glyph_set == GlyphSet::Full && self.depth != Depth::Mono
    }

    /// 只有真彩色、动效开着时才播 logo 动画（§15.4）。
    pub fn animates(&self) -> bool {
        self.pixels() && self.depth == Depth::True && self.motion_enabled()
    }

    /// 语义色 → 终端颜色；`None` 表示用终端默认色（或不铺底）。
    pub fn color(&self, tone: Tone) -> Option<Color> {
        let spec = palette::of(tone);
        match self.depth {
            Depth::Mono => None,
            Depth::True => Some(palette::rgb(if self.light {
                spec.light
            } else {
                spec.dark
            })),
            Depth::Ansi256 => Some(Color::Indexed(if self.light {
                spec.i_light
            } else {
                spec.i_dark
            })),
            Depth::Ansi16 if self.light => spec.c16_light,
            Depth::Ansi16 => self.vt_bright(spec.c16_dark),
        }
    }

    /// `from` 往 `to` 退 `pct`%（logo 拖尾、等你时的退色）。只有真彩色混色，其余返回 `from`。
    pub fn mixed(&self, from: Tone, to: Tone, pct: u8) -> Option<Color> {
        if self.depth != Depth::True {
            return self.color(from);
        }
        let pick = |t: Tone| {
            let s = palette::of(t);
            if self.light {
                s.light
            } else {
                s.dark
            }
        };
        Some(palette::rgb(palette::mix(pick(from), pick(to), pct)))
    }

    pub fn fg(&self, tone: Tone) -> Style {
        let style = self
            .color(tone)
            .map_or(Style::default(), |c| Style::default().fg(c));
        if tone == Tone::Strong && matches!(self.depth, Depth::Ansi16 | Depth::Mono) {
            return style.add_modifier(Modifier::BOLD);
        }
        style
    }

    pub fn bold(&self, tone: Tone) -> Style {
        self.fg(tone).add_modifier(Modifier::BOLD)
    }

    /// 浅底（用户消息、代码块、状态栏）：16 色和无色下不铺底。
    pub fn bg(&self, tone: Tone) -> Style {
        self.color(tone)
            .map_or(Style::default(), |c| Style::default().bg(c))
    }

    /// 选中行：有底色用 `sel`，没有就反显。
    pub fn selected(&self) -> Style {
        match self.color(Tone::Sel) {
            Some(c) => Style::default().bg(c),
            None => Style::default().add_modifier(Modifier::REVERSED),
        }
    }

    /// 实色徽标 / 按钮：`base` 底 + `on` 字；没有底色时反显。
    pub fn badge(&self, base: Tone, on: Tone) -> Style {
        match (self.color(base), self.depth) {
            (Some(bg), Depth::True | Depth::Ansi256) => Style::default()
                .bg(bg)
                .fg(self.color(on).unwrap_or(Color::Reset))
                .add_modifier(Modifier::BOLD),
            _ => self
                .fg(base)
                .add_modifier(Modifier::REVERSED | Modifier::BOLD),
        }
    }

    /// 带框的块：框线按符号集，颜色用 `tone`。
    pub fn bordered(&self, tone: Tone) -> Block<'static> {
        let (kind, set) = self.glyph_set.border();
        let block = Block::bordered()
            .border_type(kind)
            .border_style(self.fg(tone));
        match set {
            Some(set) => block.border_set(set),
            None => block,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::term::console_kind::ConsoleKind;

    fn theme(pairs: &[(&str, &str)], windows: bool) -> Theme {
        Theme::from_env(
            |key| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == key)
                    .map(|(_, v)| (*v).to_owned())
            },
            windows,
        )
    }

    #[test]
    fn depth_follows_environment() {
        let wt = theme(&[(WT_SESSION_ENV, "x")], true);
        assert_eq!((wt.depth, wt.glyph_set), (Depth::True, GlyphSet::Full));
        assert!(wt.animates());
        let conhost = theme(&[], true);
        assert_eq!(
            (conhost.depth, conhost.glyph_set),
            (Depth::Ansi256, GlyphSet::Basic)
        );
        assert!(!conhost.pixels());
        // conhost 把歧义宽度的 │ ─ 画成两格：basic 档的线和框都用 ASCII。
        assert_eq!(conhost.glyphs().vline, "|");
        assert!(conhost.glyph_set.border().1.is_some());
        assert_eq!(theme(&[(TERM_ENV, "linux")], false).depth, Depth::Ansi16);
        assert_eq!(
            theme(&[(TERM_ENV, "linux")], false).glyph_set,
            GlyphSet::Ascii
        );
        assert_eq!(
            theme(&[(TERM_ENV, "xterm"), (COLORTERM_ENV, "truecolor")], false).depth,
            Depth::True
        );
        assert_eq!(theme(&[(NO_COLOR_ENV, "1")], false).depth, Depth::Mono);
        assert_eq!(theme(&[(COLOR_ENV, "16")], false).depth, Depth::Ansi16);
        assert!(theme(&[(COLORFGBG_ENV, "0;15")], false).light);
        assert!(theme(&[(THEME_ENV, "light")], false).light);
        let reduced = theme(&[(WT_SESSION_ENV, "x"), (REDUCED_MOTION_ENV, "1")], true);
        assert!(!reduced.animates());
        assert!(!reduced.motion_enabled());
    }

    fn console(kind: ConsoleKind) -> Console {
        Console {
            kind,
            wide_ambiguous: true,
        }
    }

    #[test]
    fn legacy_console_uses_ascii_frames_and_no_motion() {
        // 就算环境变量要 full 符号集，老式控制台也退到 basic。
        let legacy = theme(&[(WT_SESSION_ENV, "x"), (GLYPHS_ENV, "full")], true)
            .with_console(console(ConsoleKind::Legacy));
        assert!(legacy.profile.legacy && legacy.profile.wide_ambiguous);
        assert_eq!(legacy.glyph_set, GlyphSet::Basic);
        assert!(!legacy.motion_enabled() && !legacy.animates() && !legacy.pixels());
        let (_, border) = legacy.glyph_set.border();
        let border = border.expect("兼容显示自带 ASCII 框线");
        assert_eq!(
            [border.top_left, border.horizontal_top, border.vertical_left],
            ["+", "-", "|"]
        );
        let g = legacy.glyphs();
        assert!([g.hline, g.vline, g.bar, g.result]
            .iter()
            .all(|s| s.is_ascii()));
        // ascii 档保持 ascii。
        let ascii =
            theme(&[(GLYPHS_ENV, "ascii")], true).with_console(console(ConsoleKind::Legacy));
        assert_eq!(ascii.glyph_set, GlyphSet::Ascii);
    }

    #[test]
    fn modern_console_keeps_glyphs_and_motion() {
        let wt = theme(&[(WT_SESSION_ENV, "x")], true).with_console(console(ConsoleKind::Modern));
        assert_eq!(wt.glyph_set, GlyphSet::Full);
        assert!(wt.motion_enabled() && wt.animates());
        assert!(!wt.profile.legacy && !wt.profile.wide_ambiguous);
    }

    #[test]
    fn mono_has_no_colors_but_keeps_reverse() {
        let mono = theme(&[(NO_COLOR_ENV, "1")], false);
        assert_eq!(mono.color(Tone::LogoL), None);
        assert!(mono.selected().add_modifier.contains(Modifier::REVERSED));
        let wt = theme(&[(WT_SESSION_ENV, "x")], true);
        assert_eq!(wt.color(Tone::LogoCursor), Some(Color::Rgb(0, 0x77, 0xff)));
    }
}
