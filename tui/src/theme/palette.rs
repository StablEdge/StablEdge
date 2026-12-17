//! 语义色名到具体颜色的四张表（设计稿 §6.2）：真彩色深 / 浅、256 色深 / 浅、16 色深 / 浅。
//! 界面代码只认 [`Tone`]，色值只写在这里。

use ratatui::style::Color;

/// 语义色名。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Tone {
    Strong,
    Muted,
    Subtle,
    Accent,
    Success,
    Warning,
    Danger,
    Tool,
    Violet,
    Border,
    BorderDim,
    Surface,
    Surface2,
    Sel,
    OnAccent,
    OnWarning,
    AddBg,
    DelBg,
    LogoL,
    LogoM,
    LogoR,
    LogoWord,
    LogoCursor,
    LogoGlow,
    LogoDim,
    WaitL,
    WaitM,
    WaitR,
}

/// 一个色名在四档色深下的取值。16 色为 `None` 表示用终端默认色或不铺底。
pub struct Spec {
    pub dark: u32,
    pub light: u32,
    pub i_dark: u8,
    pub i_light: u8,
    pub c16_dark: Option<Color>,
    pub c16_light: Option<Color>,
}

const fn spec(
    (dark, light): (u32, u32),
    (i_dark, i_light): (u8, u8),
    (c16_dark, c16_light): (Option<Color>, Option<Color>),
) -> Spec {
    Spec {
        dark,
        light,
        i_dark,
        i_light,
        c16_dark,
        c16_light,
    }
}

const GRAY: (Option<Color>, Option<Color>) = (Some(Color::DarkGray), Some(Color::DarkGray));
const NONE: (Option<Color>, Option<Color>) = (None, None);
const BLUE: (Option<Color>, Option<Color>) = (Some(Color::LightBlue), Some(Color::Blue));
const SILHOUETTE: (Option<Color>, Option<Color>) = (Some(Color::White), Some(Color::Blue));
const YELLOW: (Option<Color>, Option<Color>) = (Some(Color::Yellow), Some(Color::Yellow));

pub fn of(tone: Tone) -> Spec {
    use Tone as T;
    match tone {
        T::Strong => spec((0xf2f2f5, 0x09090b), (255, 232), NONE),
        T::Muted => spec((0x9a9aa4, 0x52525b), (247, 240), GRAY),
        T::Subtle => spec((0x7c7c86, 0x6c6c76), (244, 242), GRAY),
        T::Accent => spec((0x3c89ff, 0x0958d9), (69, 26), BLUE),
        T::Success => spec(
            (0x4ade80, 0x15803d),
            (78, 29),
            (Some(Color::Green), Some(Color::Green)),
        ),
        T::Warning => spec((0xfbbf24, 0xb45309), (214, 130), YELLOW),
        T::Danger => spec(
            (0xf87171, 0xdc2626),
            (203, 160),
            (Some(Color::LightRed), Some(Color::Red)),
        ),
        T::Tool => spec(
            (0x3fd6c2, 0x0f766e),
            (79, 30),
            (Some(Color::Cyan), Some(Color::Cyan)),
        ),
        T::Violet => spec(
            (0x818cf8, 0x4f46e5),
            (105, 62),
            (Some(Color::LightMagenta), Some(Color::Magenta)),
        ),
        T::Border => spec((0x3f3f46, 0xd3d5da), (238, 188), GRAY),
        T::BorderDim => spec((0x2a2a30, 0xe6e7ea), (236, 254), GRAY),
        T::Surface => spec((0x1c1c1c, 0xf2f1ef), (234, 255), NONE),
        T::Surface2 => spec((0x262626, 0xe9e8e5), (235, 254), NONE),
        T::Sel => spec((0x152541, 0xe6f4ff), (17, 189), NONE),
        T::OnAccent => spec(
            (0xffffff, 0xffffff),
            (231, 231),
            (Some(Color::Black), Some(Color::White)),
        ),
        T::OnWarning => spec(
            (0x1c1917, 0xffffff),
            (234, 231),
            (Some(Color::Black), Some(Color::White)),
        ),
        T::AddBg => spec((0x10291a, 0xdcfce7), (22, 194), NONE),
        T::DelBg => spec((0x331616, 0xfee2e2), (52, 224), NONE),
        // 燕子三面：深色终端用官网 light.svg，浅色终端用 dark.svg；16 色变单色剪影。
        T::LogoL => spec((0xffffff, 0x4da6ff), (231, 75), SILHOUETTE),
        T::LogoM => spec((0xdde3ec, 0x0077ff), (254, 33), SILHOUETTE),
        T::LogoR => spec((0xaeb7c4, 0x0055d4), (250, 26), SILHOUETTE),
        T::LogoWord => spec((0xffffff, 0x0c0c0c), (231, 232), NONE),
        T::LogoCursor => spec((0x0077ff, 0x0077ff), (33, 33), BLUE),
        T::LogoGlow => spec((0x4da6ff, 0xa8d4ff), (75, 153), BLUE),
        T::LogoDim => spec((0x3f3f46, 0xd3d5da), (238, 188), GRAY),
        T::WaitL => spec((0xfcd34d, 0xf59e0b), (221, 214), YELLOW),
        T::WaitM => spec((0xfbbf24, 0xd97706), (214, 172), YELLOW),
        T::WaitR => spec((0xd97706, 0xb45309), (172, 130), YELLOW),
    }
}

pub fn rgb(hex: u32) -> Color {
    let [_, r, g, b] = hex.to_be_bytes();
    Color::Rgb(r, g, b)
}

/// 两个真彩色按 `pct`（0–100，往 `to` 走的比例）混合。
pub fn mix(from: u32, to: u32, pct: u8) -> u32 {
    let [_, r1, g1, b1] = from.to_be_bytes();
    let [_, r2, g2, b2] = to.to_be_bytes();
    let p = u32::from(pct.min(100));
    let ch = |a: u8, b: u8| (u32::from(a) * (100 - p) + u32::from(b) * p) / 100;
    (ch(r1, r2) << 16) | (ch(g1, g2) << 8) | ch(b1, b2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mix_moves_toward_target() {
        assert_eq!(mix(0x000000, 0xffffff, 0), 0x000000);
        assert_eq!(mix(0x000000, 0xffffff, 100), 0xffffff);
        assert_eq!(mix(0x000000, 0xc8c8c8, 50), 0x646464);
    }
}
