//! 按下分派与框选手势：拉框 / 移动 / 拖手柄、松手收尾、点一下选中光标下的窗口、双击提交、丢捕获收尾。

use super::{Effect, Gesture, ScreenInfo, Stage};
use crate::screenshot::engine::constants::CLICK_SLOP_CSS_PX;
use crate::screenshot::engine::geometry::{
    is_empty_rect, move_rect, normalize_rect, point_in_rect, resize_rect, Point, Rect,
};
use crate::screenshot::engine::press::{press_action, PressAction};
use crate::screenshot::engine::snap::snap_rect;
use crate::screenshot::engine::tools::{start_annotation, Tool};

impl Stage {
    /// 这屏能吸附的窗口外框；截屏时没拍到（或拍失败）就是 `None`，不吸附。
    pub(super) fn snaps(&self, screen: usize) -> Option<&[Rect]> {
        self.windows.get(screen)?.as_deref()
    }

    /// 光标下要吸附的矩形（窗口与本屏的交集，没有窗口时整屏）。
    pub(super) fn snap_target(&self, screen: usize, point: Point) -> Option<Rect> {
        let windows = self.snaps(screen)?;
        let info = self.screen(screen)?;
        Some(snap_rect(windows, point, info.size))
    }

    pub(super) fn press(&mut self, screen: usize, info: ScreenInfo, point: Point) -> Vec<Effect> {
        if self.busy || self.inactive(screen) {
            return Vec::new();
        }
        self.pointer = Some((screen, point));
        self.tooltip_shown = false;
        if let Some(layout) = self.toolbar_on(screen) {
            if layout.contains(point) {
                // 工具条吃掉这一下（含按钮之间的空隙），不落到选区上。
                self.gesture = Some(Gesture::Button(layout.hit(point)));
                return vec![Effect::CaptureMouse, Effect::Redraw(screen)];
            }
        }
        // 有文字在输入：这一下只是“点别处落定”。
        if self.annotations.commit_text() {
            return vec![Effect::Redraw(screen)];
        }
        self.hovered = None;
        let ctx = self.press_context(screen, info);
        let gesture = match press_action(ctx, point) {
            PressAction::None => return Vec::new(),
            PressAction::Text => return self.open_text(screen, info, point),
            PressAction::Draw => {
                let (ink, brush) = (self.ink, self.brush);
                let started = self
                    .tool
                    .and_then(|tool| start_annotation(tool, point, ink, brush, info.scale));
                let Some(annotation) = started else {
                    return Vec::new();
                };
                self.annotations.begin(annotation);
                Gesture::Draw
            }
            PressAction::Create => {
                let snap = ctx.selection.is_none() && self.snaps(screen).is_some();
                self.selection = None;
                Gesture::Create {
                    start: point,
                    moved: false,
                    snap,
                }
            }
            PressAction::Move => Gesture::Move {
                start: point,
                rect: ctx.selection.unwrap_or_default(),
            },
            PressAction::Resize(handle) => Gesture::Resize {
                handle,
                rect: ctx.selection.unwrap_or_default(),
            },
        };
        let newly_claimed = self.claimed != Some(screen);
        self.claimed = Some(screen);
        self.gesture = Some(gesture);
        let redraw = if newly_claimed {
            Effect::RedrawAll
        } else {
            Effect::Redraw(screen)
        };
        vec![Effect::CaptureMouse, redraw]
    }

    /// 按「起点 + 当前点」算新选区（不累积误差），画标注时延伸草稿；没变化返回 `false`。
    pub(super) fn apply_gesture(&mut self, info: ScreenInfo, point: Point) -> bool {
        let Some(gesture) = self.gesture.as_mut() else {
            return false;
        };
        let next = match gesture {
            Gesture::Create { start, moved, .. } => {
                let slop = CLICK_SLOP_CSS_PX * info.scale;
                let dx = (point.x - start.x).abs() as f32;
                let dy = (point.y - start.y).abs() as f32;
                if !*moved && dx < slop && dy < slop {
                    return false;
                }
                *moved = true;
                normalize_rect(*start, point)
            }
            Gesture::Move { start, rect } => {
                move_rect(*rect, point.x - start.x, point.y - start.y, info.size)
            }
            Gesture::Resize { handle, rect } => resize_rect(*rect, *handle, point, info.size),
            Gesture::Draw => return self.annotations.extend(point),
            Gesture::Button(_) => return false,
        };
        let changed = self.selection != Some(next);
        self.selection = Some(next);
        changed
    }

    pub(super) fn release(&mut self, screen: usize, info: ScreenInfo, point: Point) -> Vec<Effect> {
        if self.gesture.is_none() || self.claimed != Some(screen) {
            return Vec::new();
        }
        self.pointer = Some((screen, point));
        self.apply_gesture(info, point);
        let mut effects = vec![Effect::ReleaseMouse];
        match self.gesture.take() {
            Some(Gesture::Button(pressed)) => {
                let hit = self.toolbar_on(screen).and_then(|layout| layout.hit(point));
                if let Some(button) = pressed.filter(|button| hit == Some(*button)) {
                    effects.extend(self.activate(screen, button));
                }
                return effects;
            }
            Some(Gesture::Draw) => {
                self.annotations.finish();
                effects.push(Effect::Redraw(screen));
            }
            // 没拖开：按下前没有选区且能吸附时选中光标下的窗口，否则不留选区。
            Some(Gesture::Create {
                moved: false, snap, ..
            }) => {
                self.selection = snap.then(|| self.snap_target(screen, point)).flatten();
            }
            _ => {}
        }
        // 缩成一条线的选区不留；选区没了就放开认领，标注跟着清空。
        if self.selection.is_some_and(is_empty_rect) {
            self.selection = None;
        }
        if self.selection.is_none() {
            self.claimed = None;
            self.annotations.reset();
            effects.push(Effect::RedrawAll);
        } else {
            super::push_unique(&mut effects, Effect::Redraw(screen));
        }
        effects.push(self.hover_cursor(screen, info, point));
        effects
    }

    /// Win32 的双击顶替了第二次按下：落在选区里（文字工具、工具条除外）就提交，否则照常当按下处理。
    pub(super) fn double_click(
        &mut self,
        screen: usize,
        info: ScreenInfo,
        point: Point,
    ) -> Vec<Effect> {
        let on_toolbar = self
            .toolbar_on(screen)
            .is_some_and(|layout| layout.contains(point));
        if on_toolbar {
            return self.press(screen, info, point);
        }
        if self.tool == Some(Tool::Text) {
            // 第一下刚开了文字框，第二下落在文字框上：网页版输入框吃掉这一下，这里也不动，
            // 否则会把刚开的空框当“点别处”落定掉。
            if self.annotations.text().is_some() {
                return Vec::new();
            }
            return self.press(screen, info, point);
        }
        let inside = self
            .selection_on(screen)
            .is_some_and(|rect| point_in_rect(rect, point));
        if inside {
            self.try_commit()
        } else {
            self.press(screen, info, point)
        }
    }

    /// 拖动中捕获被抢走：按最后的指针位置当松手；在工具条上按着的那一下作废，不触发按钮。
    pub(super) fn capture_lost(&mut self) -> Vec<Effect> {
        let (Some(screen), Some(gesture)) = (self.claimed, self.gesture) else {
            return Vec::new();
        };
        if matches!(gesture, Gesture::Button(_)) {
            self.gesture = None;
            return Vec::new();
        }
        let Some(info) = self.screen(screen) else {
            return Vec::new();
        };
        let point = self
            .pointer
            .filter(|(at, _)| *at == screen)
            .map_or_else(Point::default, |(_, point)| point);
        self.release(screen, info, point)
    }
}
