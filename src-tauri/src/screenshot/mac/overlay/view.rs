//! 覆盖窗口的内容视图：画场景、收鼠标键盘、接输入法（`NSTextInputClient`）。
//! 只做转接，逻辑在 `events.rs` / `ime.rs`；坐标系翻成 y 向下（`isFlipped`），和引擎一致。

use std::cell::Cell;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, Sel};
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSEvent, NSResponder, NSTextInputClient, NSTrackingArea, NSTrackingAreaOptions, NSView,
};
use objc2_core_foundation::CGRect;
use objc2_foundation::{
    NSArray, NSAttributedString, NSAttributedStringKey, NSObject, NSPoint, NSRange, NSRangePointer,
    NSRect, NSUInteger,
};

use super::{events, ime};

pub(super) struct ViewIvars {
    /// 第几块屏。
    pub(super) index: usize,
    /// 物理像素 / 点。
    pub(super) scale: f32,
    /// 这一下是按住 ⌃ 的左键（当右键处理，松开时也按右键交）。
    pub(super) control_click: Cell<bool>,
}

define_class!(
    // SAFETY: NSView 可以子类化；覆盖的都是 NSView / NSResponder 的公开方法，签名与头文件一致。
    #[unsafe(super(NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "StablEdgeScreenshotOverlayView"]
    #[ivars = ViewIvars]
    pub(super) struct OverlayView;

    unsafe impl NSObjectProtocol for OverlayView {}

    impl OverlayView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(isOpaque))]
        fn is_opaque(&self) -> bool {
            true
        }

        #[unsafe(method(acceptsFirstResponder))]
        fn accepts_first_responder(&self) -> bool {
            true
        }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty: NSRect) {
            events::draw(self);
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            events::mouse_down(self, event);
        }

        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            events::mouse_move(self, event);
        }

        #[unsafe(method(mouseMoved:))]
        fn mouse_moved(&self, event: &NSEvent) {
            events::mouse_move(self, event);
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            events::mouse_up(self, event);
        }

        #[unsafe(method(rightMouseDown:))]
        fn right_mouse_down(&self, event: &NSEvent) {
            events::right_mouse(self, event, true);
        }

        #[unsafe(method(rightMouseDragged:))]
        fn right_mouse_dragged(&self, event: &NSEvent) {
            events::mouse_move(self, event);
        }

        #[unsafe(method(rightMouseUp:))]
        fn right_mouse_up(&self, event: &NSEvent) {
            events::right_mouse(self, event, false);
        }

        #[unsafe(method(cursorUpdate:))]
        fn cursor_update(&self, _event: &NSEvent) {
            events::restore_cursor();
        }

        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            ime::key_down(self, event);
        }

        #[unsafe(method(performKeyEquivalent:))]
        fn perform_key_equivalent(&self, event: &NSEvent) -> bool {
            ime::key_equivalent(self, event)
        }
    }

    unsafe impl NSTextInputClient for OverlayView {
        #[unsafe(method(insertText:replacementRange:))]
        fn insert_text(&self, string: &AnyObject, _replacement: NSRange) {
            ime::insert_text(self, string);
        }

        #[unsafe(method(doCommandBySelector:))]
        fn do_command_by_selector(&self, _selector: Sel) {
            // 退格、回车、Esc 已在 keyDown 里按键交给引擎；这里不再处理，也不让系统响铃。
        }

        #[unsafe(method(setMarkedText:selectedRange:replacementRange:))]
        fn set_marked_text(&self, string: &AnyObject, _selected: NSRange, _replacement: NSRange) {
            ime::set_marked_text(self, string);
        }

        #[unsafe(method(unmarkText))]
        fn unmark_text(&self) {
            ime::unmark_text(self);
        }

        #[unsafe(method(selectedRange))]
        fn selected_range(&self) -> NSRange {
            ime::selected_range(self)
        }

        #[unsafe(method(markedRange))]
        fn marked_range(&self) -> NSRange {
            ime::marked_range(self)
        }

        #[unsafe(method(hasMarkedText))]
        fn has_marked_text(&self) -> bool {
            ime::has_marked_text(self)
        }

        #[unsafe(method_id(attributedSubstringForProposedRange:actualRange:))]
        fn attributed_substring(
            &self,
            _range: NSRange,
            _actual: NSRangePointer,
        ) -> Option<Retained<NSAttributedString>> {
            None
        }

        #[unsafe(method_id(validAttributesForMarkedText))]
        fn valid_attributes(&self) -> Retained<NSArray<NSAttributedStringKey>> {
            NSArray::new()
        }

        #[unsafe(method(firstRectForCharacterRange:actualRange:))]
        fn first_rect(&self, _range: NSRange, _actual: NSRangePointer) -> NSRect {
            ime::caret_rect(self)
        }

        #[unsafe(method(characterIndexForPoint:))]
        fn character_index(&self, _point: NSPoint) -> NSUInteger {
            0
        }

        /// 候选窗要比覆盖层高一层，不然被盖住。
        #[unsafe(method(windowLevel))]
        fn window_level(&self) -> isize {
            super::window::OVERLAY_LEVEL + 1
        }
    }
);

impl OverlayView {
    pub(super) fn create(
        mtm: MainThreadMarker,
        frame: CGRect,
        index: usize,
        scale: f32,
    ) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(ViewIvars {
            index,
            scale,
            control_click: Cell::new(false),
        });
        // SAFETY: NSView 的指定初始化方法。
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        // 不是键盘窗口的屏（多屏时）也要收移动，放大镜和吸附高亮才跟得上；顺带接管指针形状。
        let options = NSTrackingAreaOptions::MouseMoved
            | NSTrackingAreaOptions::ActiveAlways
            | NSTrackingAreaOptions::InVisibleRect
            | NSTrackingAreaOptions::CursorUpdate;
        // SAFETY: owner 是视图自己，追踪区随视图一起释放；不带 userInfo。
        let area = unsafe {
            NSTrackingArea::initWithRect_options_owner_userInfo(
                NSTrackingArea::alloc(),
                CGRect::ZERO,
                options,
                Some(&view),
                None,
            )
        };
        view.addTrackingArea(&area);
        view
    }

    pub(super) fn index(&self) -> usize {
        self.ivars().index
    }

    pub(super) fn scale(&self) -> f32 {
        self.ivars().scale
    }

    /// 记下这一下是不是 ⌃ 左键，返回之前记的值。
    pub(super) fn ivars_control_click(&self, value: bool) -> bool {
        self.ivars().control_click.replace(value)
    }

    /// 让本视图接键盘：所在窗口成为键盘窗口、本视图成为第一响应者。
    pub(super) fn take_keyboard(&self) {
        if let Some(window) = self.window() {
            if !window.isKeyWindow() {
                window.makeKeyWindow();
            }
            window.makeFirstResponder(Some(self));
        }
    }
}
