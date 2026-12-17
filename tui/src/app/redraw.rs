//! 什么时候整屏清空再重画（`term::force_full_redraw`）。
//!
//! 平时按差量输出：只写和上一帧不同的格子。布局整块换掉时（切屏、开关浮层、审批卡出现 /
//! 收起 / 展开、待办条展开收起），终端上残留的宽字符半格、上一帧的边框可能没被覆盖到，
//! 所以这些时候整屏清空重画一次。Ctrl+L 和改窗口大小（[`App::redraw_all`]）也一样。
//! 兼容显示（`RenderProfile::full_redraw`）每帧都整屏重画。

use super::{App, Overlay, Screen};

/// 一帧的大布局：变了就整屏重画。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Layout {
    screen: u8,
    overlay: Option<u8>,
    card_shown: bool,
    card_folded: bool,
    card_expanded: bool,
    todo_expanded: bool,
}

#[derive(Default)]
pub(super) struct Redraw {
    requested: bool,
    last: Option<Layout>,
}

impl Redraw {
    /// 这一帧要不要整屏重画，顺带记下这一帧的布局、清掉请求。第一帧不算变化（刚进备用屏，
    /// 屏幕本来就是空的）。
    pub(super) fn due(&mut self, now: Layout, always: bool) -> bool {
        let changed = self.last.is_some_and(|last| last != now);
        self.last = Some(now);
        let requested = std::mem::take(&mut self.requested);
        always || requested || changed
    }

    pub(super) fn request(&mut self) {
        self.requested = true;
    }
}

fn screen_kind(screen: &Screen) -> u8 {
    match screen {
        Screen::Splash(_) => 0,
        #[cfg(not(feature = "me"))]
        Screen::Login(_) => 1,
        Screen::Chat => 2,
        Screen::OldGui => 3,
    }
}

fn overlay_kind(overlay: &Overlay) -> u8 {
    match overlay {
        Overlay::Slash(_) => 0,
        Overlay::Model(_) => 1,
        Overlay::Mode(_) => 2,
        Overlay::Help => 3,
        Overlay::Focus(_) => 4,
        Overlay::Mobile(_) => 5,
        Overlay::OAuth(_) => 6,
        Overlay::Manage(_) => 7,
        Overlay::ThreadsManage(_) => 8,
        Overlay::Connect(_) => 9,
        Overlay::SyncPanels(_) => 10,
        Overlay::Git(_) => 11,
        Overlay::Secret(_) => 12,
        #[cfg(not(feature = "me"))]
        Overlay::Team(_) => 13,
        Overlay::AccountData(_) => 14,
        Overlay::Memory(_) => 16,
        #[cfg(feature = "me")]
        Overlay::MeModels(_) => 18,
        #[cfg(not(feature = "me"))]
        Overlay::AuditNotice(_) => 17,
    }
}

/// 办公室的 `@` 补全列表：不占 `Overlay`，开关时一样整屏重画。
const MENTION_KIND: u8 = 15;

impl App {
    /// 下一帧整屏清空再重画。Ctrl+L 用；改窗口大小的处理也调这个。
    pub fn redraw_all(&mut self) {
        self.redraw.request();
        self.dirty = true;
    }

    pub(super) fn layout(&self) -> Layout {
        Layout {
            screen: screen_kind(&self.screen),
            overlay: self
                .overlay
                .as_ref()
                .map(overlay_kind)
                .or(self.mention_open().then_some(MENTION_KIND)),
            card_shown: !self.prompts.is_empty(),
            card_folded: self.card_folded,
            card_expanded: self.card_expanded,
            todo_expanded: self.transcript.todo_expanded,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(screen: u8, overlay: Option<u8>) -> Layout {
        Layout {
            screen,
            overlay,
            card_shown: false,
            card_folded: false,
            card_expanded: false,
            todo_expanded: false,
        }
    }

    #[test]
    fn first_frame_and_same_layout_use_diff() {
        let mut redraw = Redraw::default();
        assert!(!redraw.due(layout(2, None), false));
        assert!(!redraw.due(layout(2, None), false));
    }

    #[test]
    fn screen_or_overlay_change_redraws_once() {
        let mut redraw = Redraw::default();
        redraw.due(layout(1, None), false);
        assert!(redraw.due(layout(2, None), false), "switch screen");
        assert!(redraw.due(layout(2, Some(0)), false), "open overlay");
        assert!(redraw.due(layout(2, Some(3)), false), "other overlay");
        assert!(redraw.due(layout(2, None), false), "close overlay");
        assert!(!redraw.due(layout(2, None), false));
    }

    #[test]
    fn card_and_todo_changes_redraw() {
        let mut redraw = Redraw::default();
        let base = layout(2, None);
        redraw.due(base, false);
        for changed in [
            Layout {
                card_shown: true,
                ..base
            },
            Layout {
                card_folded: true,
                ..base
            },
            Layout {
                card_expanded: true,
                ..base
            },
            Layout {
                todo_expanded: true,
                ..base
            },
        ] {
            assert!(redraw.due(changed, false));
            assert!(redraw.due(base, false));
        }
    }

    #[test]
    fn request_is_one_shot_and_legacy_always_redraws() {
        let mut redraw = Redraw::default();
        redraw.due(layout(2, None), false);
        redraw.request();
        assert!(redraw.due(layout(2, None), false));
        assert!(!redraw.due(layout(2, None), false));
        assert!(redraw.due(layout(2, None), true));
        assert!(redraw.due(layout(2, None), true));
    }
}
