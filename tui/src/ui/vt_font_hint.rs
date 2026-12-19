//! Linux 纯文字控制台上二维码放不下时的换字体提示。**只给命令，不替用户改字体**。
//!
//! 内核控制台不能按 Ctrl+减号调字号，图形终端那套提示在这里没用。控制台字体又常常没有 ▄
//! （Ubuntu 默认的 Uni2-Fixed16 就没有），码只能用色块画，面积是半块画法的四倍。
//! 这里在本机字体目录里找一个有 ▄ 的字体，给出确切的 `setfont` 命令。换完字体要重开终端版：
//! 字体覆盖每个进程只探测一次（`term::vt::font`）。
//!
//! 文案和 `ui::vt_notice` 一样，写成具名英文 ASCII 常量，不进 i18n：控制台字体画不了中文，
//! 译文永远显示不出来。
//!
//! 候选字体都在 12-07 读过字体映射表，确认有 ▄：Ubuntu 24.04（console-setup）、Fedora 44（kbd）。
//! 运行时只看文件在不在，不解压读表（终端版没有解压依赖）。

use std::path::Path;
use std::sync::OnceLock;

use crate::term::vt::{self, FontCoverage};
use crate::theme::{GlyphSet, Theme};

/// 字体目录：Debian / Ubuntu（console-setup），Fedora / Arch（kbd）。只给字体名时，
/// `setfont` 也会在这些目录里找。
const FONT_DIRS: [&str; 2] = ["/usr/share/consolefonts", "/usr/lib/kbd/consolefonts"];
const FONT_SUFFIXES: [&str; 4] = [".psf.gz", ".psfu.gz", ".psf", ".psfu"];
/// 有 ▄、和常见默认字体一样 8×16 的字体：换上后屏幕行列数基本不变，码改用半块画法，
/// 只占原来四分之一的地方。
const SAME_SIZE_FONTS: [&str; 4] = [
    "CyrKoi-VGA16",
    "CyrKoi-Fixed16",
    "eurlatgr",
    "latarcyrheb-sun16",
];
/// 有 ▄ 的 8×8 字体：行数翻倍，给连半块画法都放不下的屏幕用。
const SMALL_FONTS: [&str; 2] = ["Uni2-VGA8", "lat0-08"];
const HALF_BLOCK: char = '▄';

const NEED_SLOT: &str = "{need}";
const NOW_SLOT: &str = "{now}";
const FONT_SLOT: &str = "{font}";
/// 字体没有 ▄。
const NO_HALF_BLOCK: &str = "This console font has no half-block character, so the QR code is \
    drawn with large blocks and needs {need} (the screen is {now}). Quit, run: setfont {font} \
    (it lasts until reboot), then start again and reopen /mobile.";
/// 字体有 ▄，还是放不下。
const SMALLER_FONT: &str = "The QR code needs {need} (the screen is {now}). Quit, load a \
    smaller console font: setfont {font} (it lasts until reboot), then start again and reopen \
    /mobile.";
/// 本机一个候选字体都没有。
const NO_CANDIDATE: &str = "The QR code needs {need} (the screen is {now}). Load a console font \
    that has block characters and more rows (for example Terminus 8x16 or 8x8) with setfont, \
    then start again and reopen /mobile.";

/// 哪一组候选字体。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Group {
    SameSize,
    Small,
}

impl Group {
    fn fonts(self) -> &'static [&'static str] {
        match self {
            Self::SameSize => &SAME_SIZE_FONTS,
            Self::Small => &SMALL_FONTS,
        }
    }
}

/// 算提示要的尺寸：码至少要 `need`（列、行），屏幕现在是 `now`；`half_fits` 表示换成
/// 半块画法后现在的屏幕放得下。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Room {
    pub need: (u16, u16),
    pub now: (u16, u16),
    pub half_fits: bool,
}

/// 纯文字控制台上的提示；不是控制台（不是 console 符号集或没读到字体）时为 `None`，
/// 调用方照旧用图形终端的提示。
pub fn console_hint(theme: &Theme, room: Room) -> Option<String> {
    if theme.glyph_set != GlyphSet::Console {
        return None;
    }
    hint(vt::font()?, room, installed)
}

/// 选模板和字体（纯函数，便于单测）。`find` 在一组候选里挑本机装了的第一个。
fn hint(
    font: &FontCoverage,
    room: Room,
    find: impl Fn(Group) -> Option<&'static str>,
) -> Option<String> {
    let has_half = font.covers(HALF_BLOCK);
    let (template, group) = match (has_half, room.half_fits) {
        (false, true) => (NO_HALF_BLOCK, Group::SameSize),
        (false, false) => (NO_HALF_BLOCK, Group::Small),
        (true, _) => (SMALLER_FONT, Group::Small),
    };
    let size = |(w, h): (u16, u16)| format!("{w} x {h}");
    let text = match find(group) {
        Some(name) => template.replace(FONT_SLOT, name),
        None => NO_CANDIDATE.to_owned(),
    };
    Some(
        text.replace(NEED_SLOT, &size(room.need))
            .replace(NOW_SLOT, &size(room.now)),
    )
}

/// 本机装了的第一个候选。每组只查一次文件系统（提示每帧都画）。
fn installed(group: Group) -> Option<&'static str> {
    static SAME: OnceLock<Option<&'static str>> = OnceLock::new();
    static SMALL: OnceLock<Option<&'static str>> = OnceLock::new();
    let cell = match group {
        Group::SameSize => &SAME,
        Group::Small => &SMALL,
    };
    *cell.get_or_init(|| first_existing(group.fonts(), |path| path.exists()))
}

/// 候选里第一个在任一字体目录、以任一后缀存在的字体名。
fn first_existing(
    fonts: &'static [&'static str],
    exists: impl Fn(&Path) -> bool,
) -> Option<&'static str> {
    fonts.iter().copied().find(|name| {
        FONT_DIRS.iter().any(|dir| {
            FONT_SUFFIXES
                .iter()
                .any(|suffix| exists(&Path::new(dir).join(format!("{name}{suffix}"))))
        })
    })
}

#[cfg(test)]
#[path = "vt_font_hint_tests.rs"]
mod tests;
