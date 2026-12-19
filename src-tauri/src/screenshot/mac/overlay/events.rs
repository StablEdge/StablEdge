//! 视图的绘制与鼠标事件 → 引擎输入（键盘与输入法见 `ime.rs`）。
//!
//! 对齐 Windows 版：左键按下 / 拖动 / 松开、第二下按下算双击、右键按下松开（右键取消）。
//! mac 惯例里按住 ⌃ 点左键就是右键（没有右键的触控板），也按右键交。

use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSGraphicsContext};
use objc2_core_graphics::CGContext;

use super::input_map::point_of;
use super::view::OverlayView;
use super::{cursor, ui};
use crate::screenshot::engine::geometry::Point;
use crate::screenshot::engine::input::{Button, Input};

/// 双击：同一处连按第二下（AppKit 的 clickCount 按系统双击间隔算）。
const DOUBLE_CLICK: isize = 2;

/// drawRect：把坐标系从点缩到物理像素（视图已是 y 向下），再画场景。
pub(super) fn draw(view: &OverlayView) {
    let Some(graphics) = NSGraphicsContext::currentContext() else {
        return;
    };
    let ctx = graphics.CGContext();
    let scale = f64::from(view.scale());
    CGContext::save_g_state(Some(&ctx));
    CGContext::scale_ctm(Some(&ctx), 1.0 / scale, 1.0 / scale);
    ui::paint(view.index(), &ctx);
    CGContext::restore_g_state(Some(&ctx));
}

/// 事件位置 → 本屏物理像素。
pub(super) fn point(view: &OverlayView, event: &NSEvent) -> Point {
    let local = view.convertPoint_fromView(event.locationInWindow(), None);
    point_of(local.x, local.y, view.scale())
}

fn control_held(event: &NSEvent) -> bool {
    event
        .modifierFlags()
        .contains(NSEventModifierFlags::Control)
}

pub(super) fn mouse_down(view: &OverlayView, event: &NSEvent) {
    // 点到别的屏：键盘跟过去（Esc、Enter 落在正在操作的屏）。
    view.take_keyboard();
    let point = point(view, event);
    if control_held(event) {
        view.ivars_control_click(true);
        ui::dispatch(
            view.index(),
            Input::PointerDown {
                point,
                button: Button::Right,
            },
        );
        return;
    }
    let input = if event.clickCount() == DOUBLE_CLICK {
        Input::DoubleClick { point }
    } else {
        Input::PointerDown {
            point,
            button: Button::Left,
        }
    };
    ui::dispatch(view.index(), input);
}

pub(super) fn mouse_move(view: &OverlayView, event: &NSEvent) {
    let point = point(view, event);
    ui::dispatch(view.index(), Input::PointerMove { point });
}

pub(super) fn mouse_up(view: &OverlayView, event: &NSEvent) {
    let button = if view.ivars_control_click(false) {
        Button::Right
    } else {
        Button::Left
    };
    let point = point(view, event);
    ui::dispatch(view.index(), Input::PointerUp { point, button });
}

pub(super) fn right_mouse(view: &OverlayView, event: &NSEvent, down: bool) {
    let point = point(view, event);
    let button = Button::Right;
    let input = if down {
        view.take_keyboard();
        Input::PointerDown { point, button }
    } else {
        Input::PointerUp { point, button }
    };
    ui::dispatch(view.index(), input);
}

/// 指针进了视图（或系统要求刷新指针）：按状态机最后给的形状恢复。
pub(super) fn restore_cursor() {
    if let Some(kind) = ui::with_ui(|ui| ui.cursor) {
        cursor::set(kind);
    }
}
