//! 每块屏一扇覆盖窗口：无边框、盖在所有窗口（含菜单栏、程序坞、全屏应用）之上、跟到每个桌面空间。
//!
//! 无边框窗口默认当不了键盘窗口，子类化放开 `canBecomeKeyWindow`（要收 Esc、Enter 和打字）。
//!
//! 另外接住 `sendEvent:` 里的 Objective-C 异常（保护清单 §73）：AppKit 自己的事件循环遇到异常是记一笔接着跑，
//! 但 tao 把 `-[NSApplication sendEvent:]` 换成了 `extern "C"` 的 Rust 函数，异常开到那里只会 abort 整个程序。
//! 覆盖层窗口在自己这一层接住、记下名字和原因，行为与 AppKit 默认一致。

use std::cell::Cell;
use std::panic::AssertUnwindSafe;

use objc2::rc::Retained;
use objc2::{define_class, exception, msg_send, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSBackingStoreType, NSColor, NSEvent, NSResponder, NSWindow, NSWindowAnimationBehavior,
    NSWindowCollectionBehavior, NSWindowStyleMask,
};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::NSObject;

use super::super::capture::Layout;
use super::view::OverlayView;

/// `NSScreenSaverWindowLevel`：比菜单栏（24）、程序坞、弹出菜单都高。
pub(super) const OVERLAY_LEVEL: isize = 1000;

/// 一个进程里最多记这么多条被接住的异常（同一个问题可能每次移动都抛）。
const MAX_LOGGED_EXCEPTIONS: u32 = 5;

thread_local! {
    static LOGGED_EXCEPTIONS: Cell<u32> = const { Cell::new(0) };
}

/// 把事件交给 NSWindow 的默认分发，途中抛出的 Objective-C 异常在这里接住。
fn dispatch_guarded(window: &OverlayWindow, event: &NSEvent) {
    // SAFETY: 调父类同名方法，参数原样传下去。闭包中途被异常打断时，覆盖层状态的借用都是
    // RefCell 守卫，会随展开放开；这与 AppKit 自己在事件循环里接异常的效果一样。
    let result = exception::catch(AssertUnwindSafe(|| unsafe {
        let _: () = msg_send![super(window), sendEvent: event];
    }));
    if let Err(error) = result {
        let logged = LOGGED_EXCEPTIONS.with(|count| {
            let seen = count.get();
            count.set(seen.saturating_add(1));
            seen
        });
        if logged < MAX_LOGGED_EXCEPTIONS {
            tracing::error!(
                code = "SCREENSHOT_OVERLAY_OBJC_EXCEPTION",
                event_type = event.r#type().0,
                exception = ?error,
                "screenshot overlay caught an Objective-C exception while handling an event"
            );
        }
    }
}

define_class!(
    // SAFETY: NSWindow 可以子类化；覆盖两个只读询问和 `sendEvent:`（仍交给父类），不加实例变量。
    #[unsafe(super(NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "StablEdgeScreenshotOverlayWindow"]
    pub(super) struct OverlayWindow;

    impl OverlayWindow {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            true
        }

        #[unsafe(method(sendEvent:))]
        fn send_event(&self, event: &NSEvent) {
            dispatch_guarded(self, event);
        }
    }
);

/// CG 全局坐标（左上为原点、y 向下，点）→ Cocoa 屏幕坐标（主屏左下为原点、y 向上）。
pub(super) fn cocoa_frame(bounds: CGRect, main_height: f64) -> CGRect {
    CGRect::new(
        CGPoint::new(
            bounds.origin.x,
            main_height - bounds.origin.y - bounds.size.height,
        ),
        bounds.size,
    )
}

/// 建一块屏的窗口和视图（还不显示）。
pub(super) fn create(
    mtm: MainThreadMarker,
    index: usize,
    layout: &Layout,
    main_height: f64,
    scale: f32,
) -> (Retained<OverlayWindow>, Retained<OverlayView>) {
    let frame = cocoa_frame(layout.bounds, main_height);
    let this = OverlayWindow::alloc(mtm).set_ivars(());
    // SAFETY: 标准的 NSWindow 指定初始化方法；无边框、缓冲、不延迟建窗（首帧要先画进后备缓冲）。
    let window: Retained<OverlayWindow> = unsafe {
        msg_send![
            super(this),
            initWithContentRect: frame,
            styleMask: NSWindowStyleMask::Borderless,
            backing: NSBackingStoreType::Buffered,
            defer: false,
        ]
    };
    // SAFETY: 窗口由我们的 Retained 持有、显式关闭，关时不能让 AppKit 再释放一次。
    unsafe { window.setReleasedWhenClosed(false) };
    window.setLevel(OVERLAY_LEVEL);
    window.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::IgnoresCycle,
    );
    window.setOpaque(true);
    window.setHasShadow(false);
    window.setBackgroundColor(Some(&NSColor::blackColor()));
    window.setHidesOnDeactivate(false);
    window.setAnimationBehavior(NSWindowAnimationBehavior::None);
    // 键盘窗口上的移动事件（放大镜、吸附高亮）；别的屏靠视图的追踪区。
    window.setAcceptsMouseMovedEvents(true);
    // 显式再摆一次：初始化时 AppKit 可能把窗口挪到「它认为」的屏上。
    window.setFrame_display(frame, false);
    let content = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(frame.size.width, frame.size.height),
    );
    let view = OverlayView::create(mtm, content, index, scale);
    window.setContentView(Some(&view));
    window.makeFirstResponder(Some(&view));
    (window, view)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cg_bounds_become_cocoa_frames() {
        // 主屏 1440×900；副屏在主屏右侧、顶边对齐，高 1080。
        let bounds = CGRect::new(CGPoint::new(1440.0, 0.0), CGSize::new(1920.0, 1080.0));
        let frame = cocoa_frame(bounds, 900.0);
        assert_eq!(frame.origin, CGPoint::new(1440.0, -180.0));
        assert_eq!(frame.size, bounds.size);
        let main = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1440.0, 900.0));
        assert_eq!(cocoa_frame(main, 900.0).origin, CGPoint::new(0.0, 0.0));
    }
}
