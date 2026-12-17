//! Linux 纯文字控制台（内核虚拟终端，VT，`Ctrl+Alt+F3` 那种）的识别和字体覆盖。
//!
//! 内核控制台字体最多 512 个字形，通常没有中日韩、泰文、孟加拉文、阿拉伯文，✦、圆角框线、
//! 半块字符也不一定有，也只有 16 色。这里只回答两件事：现在是不是 VT；VT 当前字体能画哪些
//! Unicode 字符（[`FontCoverage`]）。怎么降级由各处按覆盖去查：界面语言（`i18n::display`）、
//! 字形（`theme::substitutes` + `ui::vt_cells`）、二维码（`ui::qr`）、色深（`theme::vt`）。
//!
//! 识别规则：stdout 是终端，并且 `ioctl(KDGETMODE)` 成功（只有内核 VT 认这个调用；伪终端、
//! 串口返回 ENOTTY）。fbterm、kmscon、tmux、SSH 都是伪终端，照常走正常路径。`TERM=linux`
//! 只作辅助（`theme` 里原有的「TERM=linux → ASCII 符号、16 色」规则不变），不单独当成 VT。
//!
//! 字体覆盖：`ioctl(GIO_UNIMAP)` 读当前字体的 Unicode 映射表（只读，不需要特权）。读失败
//! 当作只保证 ASCII。真正的系统调用只在 Linux 上做（`vt_linux`），其他平台一律「不是 VT」，
//! 行为不变。结果整个进程只探测一次。

use std::collections::HashSet;
use std::sync::OnceLock;

#[cfg(target_os = "linux")]
use super::vt_linux;

/// 内核 `struct unipair`：一个 Unicode 码位映射到字体里的第几个字形。
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UniPair {
    pub unicode: u16,
    /// 字形序号：只为对齐内核结构体的布局，不读。
    pub _fontpos: u16,
}

/// 当前控制台字体能画的字符。可打印 ASCII 一律当作能画（内核字体都有，映射表读不到也这么算）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FontCoverage {
    chars: HashSet<char>,
}

impl FontCoverage {
    /// 映射表读不到：只保证 ASCII。
    pub fn ascii_only() -> Self {
        Self::default()
    }

    /// 由映射表条目建表。代理区码位（不是合法字符）跳过；同一字符映射多次只记一次。
    pub fn from_pairs(pairs: &[UniPair]) -> Self {
        let chars = pairs
            .iter()
            .filter_map(|p| char::from_u32(u32::from(p.unicode)))
            .collect();
        Self { chars }
    }

    /// 这个字符能不能画。
    pub fn covers(&self, c: char) -> bool {
        is_printable_ascii(c) || self.chars.contains(&c)
    }
}

/// 可打印 ASCII（空格到 `~`）。
fn is_printable_ascii(c: char) -> bool {
    c == ' ' || c.is_ascii_graphic()
}

/// 探测结果：`None` 不是 VT；`Some` 是 VT，里面的 `None` 表示映射表没读到。
type Probe = Option<Option<Vec<UniPair>>>;

/// 探测结果建成覆盖表（纯函数，便于单测）：不是 VT 返回 `None`。
pub fn coverage_of(probe: Probe) -> Option<FontCoverage> {
    let unimap = probe?;
    Some(unimap.map_or_else(FontCoverage::ascii_only, |pairs| {
        FontCoverage::from_pairs(&pairs)
    }))
}

/// 当前是不是 VT；是的话返回字体覆盖。整个进程只探测一次。
pub fn font() -> Option<&'static FontCoverage> {
    static FONT: OnceLock<Option<FontCoverage>> = OnceLock::new();
    FONT.get_or_init(|| coverage_of(platform_probe())).as_ref()
}

#[cfg(target_os = "linux")]
fn platform_probe() -> Probe {
    vt_linux::probe()
}

/// 非 Linux：没有内核 VT。
#[cfg(not(target_os = "linux"))]
fn platform_probe() -> Probe {
    None
}

#[cfg(test)]
#[path = "vt_tests.rs"]
mod tests;
