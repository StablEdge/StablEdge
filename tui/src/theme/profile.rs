//! 渲染档（RenderProfile）：老式控制台（`term::console_kind`）下走兼容显示。所有「动效要不要播、
//! 要不要整屏重画、宽度按不按保守算」都只问这里，不在各处自己判断。
//!
//! 兼容显示 = 每帧先整屏清空再画（不走差量）、不播任何动效、线框和分隔线用 ASCII、
//! 每格字符按保守宽度检查（见 `ui::legacy_cells`）。

use std::time::Duration;

/// 正常模式两帧之间至少隔这么久（每秒最多 30 帧）。
const FRAME_GAP: Duration = Duration::from_millis(33);
/// 兼容显示每帧都整屏清空重画，帧率压到每秒 10 帧，少闪一些。
const LEGACY_FRAME_GAP: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RenderProfile {
    /// 老式控制台：走兼容显示。
    pub legacy: bool,
    /// `STABLEDGE_TUI_REDUCED_MOTION=1`：用户自己要求不播动效。
    pub reduce_motion: bool,
    /// 歧义宽度字符会被画成两格（只在兼容显示下用）。
    pub wide_ambiguous: bool,
}

impl RenderProfile {
    /// 动效总开关：spinner、logo 动画、闪烁、渐变都看它。
    pub fn motion_enabled(self) -> bool {
        !self.legacy && !self.reduce_motion
    }

    /// 每帧画之前先整屏清空，不走差量更新。
    pub fn full_redraw(self) -> bool {
        self.legacy
    }

    /// 线框、分隔线、代码块只用 ASCII。
    pub fn ascii_frames(self) -> bool {
        self.legacy
    }

    /// 出帧前按保守宽度检查每一格（歧义宽度、emoji、私用区）。
    pub fn conservative_width(self) -> bool {
        self.legacy
    }

    /// 两帧之间至少隔多久。
    pub fn frame_gap(self) -> Duration {
        if self.legacy {
            LEGACY_FRAME_GAP
        } else {
            FRAME_GAP
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_turns_everything_on_and_motion_off() {
        let legacy = RenderProfile {
            legacy: true,
            ..RenderProfile::default()
        };
        assert!(!legacy.motion_enabled());
        assert!(legacy.full_redraw() && legacy.ascii_frames() && legacy.conservative_width());
        assert!(legacy.frame_gap() > RenderProfile::default().frame_gap());
    }

    #[test]
    fn modern_keeps_diff_rendering_and_motion() {
        let modern = RenderProfile::default();
        assert!(modern.motion_enabled());
        assert!(!modern.full_redraw() && !modern.ascii_frames() && !modern.conservative_width());
        let reduced = RenderProfile {
            reduce_motion: true,
            ..modern
        };
        assert!(!reduced.motion_enabled());
        // 只关动效，不改渲染方式。
        assert!(!reduced.full_redraw());
    }
}
