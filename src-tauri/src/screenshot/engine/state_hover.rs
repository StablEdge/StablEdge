//! 指针跟踪与悬停：指针形状、工具条悬停与提示、放大镜、窗口吸附高亮、按 C 复制颜色、定时器。

use super::{push_unique, Effect, Gesture, ScreenInfo, Stage};
use crate::screenshot::engine::geometry::{clamp, Point, Rect};
use crate::screenshot::engine::input::Timer;
use crate::screenshot::engine::layout_constants::{COPIED_FLASH_MS, TOOLTIP_DELAY_MS};
use crate::screenshot::engine::press::{cursor_for, press_action, CursorKind};
use crate::screenshot::engine::toolbar::ToolbarButton;

impl Stage {
    /// 放大镜对准哪个像素：没有选区时悬停（本屏没被别的屏认领、不在提交中）、拉框中、拖手柄时显示；
    /// 移动选区、画标注、点工具条时不显示。
    pub(crate) fn magnifier_on(&self, screen: usize) -> Option<Point> {
        let (at, point) = self.pointer?;
        if at != screen || self.busy || self.inactive(screen) {
            return None;
        }
        let shown = match self.gesture {
            None => self.selection_on(screen).is_none(),
            Some(Gesture::Create { .. } | Gesture::Resize { .. }) => true,
            Some(_) => false,
        };
        let info = self.screen(screen)?;
        // 指针夹在 [0, 宽] 里（选区边要能压到屏边），取色得落在屏内像素上。
        shown.then(|| Point {
            x: clamp(point.x, 0, info.size.width - 1),
            y: clamp(point.y, 0, info.size.height - 1),
        })
    }

    /// 窗口吸附的悬停高亮：没有选区、没在拖动（或按下还没拖开）时，光标下的窗口。
    pub(crate) fn snap_hover(&self, screen: usize) -> Option<Rect> {
        let (at, point) = self.pointer?;
        if at != screen || self.busy || self.inactive(screen) || self.selection.is_some() {
            return None;
        }
        match self.gesture {
            None
            | Some(Gesture::Create {
                moved: false,
                snap: true,
                ..
            }) => self.snap_target(screen, point),
            _ => None,
        }
    }

    /// 补上吸附用的窗口外框（覆盖层现身后才拍，不占首帧时间）。返回要重画的屏：指针已经停在
    /// 某块屏上时，那块屏的吸附高亮现在才有。
    pub(crate) fn set_windows(&mut self, windows: Vec<Option<Vec<Rect>>>) -> Vec<Effect> {
        self.windows = windows;
        self.pointer
            .filter(|(screen, _)| self.snap_hover(*screen).is_some())
            .map(|(screen, _)| vec![Effect::Redraw(screen)])
            .unwrap_or_default()
    }

    /// 指针下的工具条按钮（画悬停底色）。
    pub(crate) fn hovered(&self) -> Option<ToolbarButton> {
        self.hovered
    }

    /// 到点该显示的悬停提示。
    pub(crate) fn tooltip(&self) -> Option<ToolbarButton> {
        self.hovered.filter(|_| self.tooltip_shown)
    }

    /// 放大镜信息条显示「已复制」。
    pub(crate) fn copied(&self) -> bool {
        self.copied
    }

    pub(super) fn hover_cursor(&self, screen: usize, info: ScreenInfo, point: Point) -> Effect {
        if self
            .toolbar_on(screen)
            .is_some_and(|layout| layout.contains(point))
        {
            return Effect::SetCursor(CursorKind::Arrow);
        }
        let action = press_action(self.press_context(screen, info), point);
        Effect::SetCursor(cursor_for(action, self.inactive(screen)))
    }

    pub(super) fn pointer_moved(
        &mut self,
        screen: usize,
        info: ScreenInfo,
        point: Point,
    ) -> Vec<Effect> {
        let mut effects = Vec::new();
        // 指针换了屏：上一屏的放大镜、吸附高亮要擦掉（没有跨窗口的离开消息可等）。
        if let Some((before, _)) = self.pointer.filter(|(before, _)| *before != screen) {
            if self.magnifier_on(before).is_some() || self.snap_hover(before).is_some() {
                effects.push(Effect::Redraw(before));
            }
        }
        self.pointer = Some((screen, point));
        if self.gesture.is_none() {
            effects.push(self.hover_cursor(screen, info, point));
            effects.extend(self.hover_toolbar(screen, point));
        } else if self.claimed == Some(screen) && self.apply_gesture(info, point) {
            effects.push(Effect::Redraw(screen));
        }
        if self.magnifier_on(screen).is_some() || self.snap_hover(screen).is_some() {
            push_unique(&mut effects, Effect::Redraw(screen));
        }
        effects
    }

    /// 悬停的按钮变了：重画悬停底色，停在按钮上就起提示的定时器。
    fn hover_toolbar(&mut self, screen: usize, point: Point) -> Vec<Effect> {
        let hit = self.toolbar_on(screen).and_then(|layout| layout.hit(point));
        if hit == self.hovered {
            return Vec::new();
        }
        self.hovered = hit;
        self.tooltip_shown = false;
        let mut effects = vec![Effect::Redraw(screen)];
        if hit.is_some() {
            effects.push(Effect::StartTimer {
                screen,
                timer: Timer::Tooltip,
                ms: TOOLTIP_DELAY_MS,
            });
        }
        effects
    }

    /// 按 C：只在放大镜显示时复制它对准的像素颜色（输入文字、有选区时都不触发）。
    pub(super) fn copy_color(&mut self) -> Vec<Effect> {
        let Some((screen, _)) = self.pointer else {
            return Vec::new();
        };
        let Some(point) = self.magnifier_on(screen) else {
            return Vec::new();
        };
        self.copied = true;
        vec![
            Effect::CopyColor { screen, point },
            Effect::StartTimer {
                screen,
                timer: Timer::CopiedFlash,
                ms: COPIED_FLASH_MS,
            },
            Effect::Redraw(screen),
        ]
    }

    pub(super) fn timer_fired(&mut self, screen: usize, timer: Timer) -> Vec<Effect> {
        match timer {
            Timer::Tooltip => {
                if self.hovered.is_none() || self.tooltip_shown {
                    return Vec::new();
                }
                self.tooltip_shown = true;
            }
            Timer::CopiedFlash => {
                if !self.copied {
                    return Vec::new();
                }
                self.copied = false;
            }
        }
        vec![Effect::Redraw(screen)]
    }
}
