//! 指针形状：引擎的 [`CursorKind`] → `NSCursor`。
//!
//! AppKit 公开的指针里没有斜向缩放和四向移动：先用系统自带的同名私有指针（窗口拖角用的那套，
//! Chromium / WebKit 也这么取），取不到再退回公开的近似形状，不会因为缺指针而失败。
//!
//! macOS 27 的 `+[NSCursor _moveCursor]` 方法还在（有真实实现、`respondsToSelector:` 为真），调用却抛
//! `NSInvalidArgumentException: unrecognized selector`：异常一路开到 tao 的 `extern "C"` `sendEvent:`
//! 就整个程序 abort（保护清单 §73）。所以私有指针一律在 `exception::catch` 里取，抛了就当没有，
//! 结果按选择子缓存（每个只试一次）。

use std::cell::RefCell;
use std::collections::HashMap;
use std::panic::AssertUnwindSafe;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, Sel};
use objc2::{exception, msg_send, sel, ClassType};
use objc2_app_kit::NSCursor;

use crate::screenshot::engine::press::CursorKind;

thread_local! {
    /// 私有指针的取值结果（含「没有」）。只在主线程用。
    static PRIVATE_CURSORS: RefCell<HashMap<Sel, Option<Retained<NSCursor>>>> =
        RefCell::new(HashMap::new());
}

/// 系统私有的类方法指针；没有、或调用抛了异常，就返回 `None`。
fn private_cursor(selector: Sel) -> Option<Retained<NSCursor>> {
    if let Some(cached) = PRIVATE_CURSORS.with(|cache| cache.borrow().get(&selector).cloned()) {
        return cached;
    }
    let cursor = load_private_cursor(selector);
    PRIVATE_CURSORS.with(|cache| {
        cache.borrow_mut().insert(selector, cursor.clone());
    });
    cursor
}

fn load_private_cursor(selector: Sel) -> Option<Retained<NSCursor>> {
    let class: &AnyClass = NSCursor::class();
    if !class.metaclass().responds_to(selector) {
        return None;
    }
    // SAFETY: 上面确认了 NSCursor 有这个无参类方法；它返回一个（自动释放的）NSCursor 或 nil。
    // 闭包里只有这一次消息发送，异常中途退出不会留下半改的状态。
    let result = exception::catch(AssertUnwindSafe(|| -> Option<Retained<NSCursor>> {
        unsafe { msg_send![class, performSelector: selector] }
    }));
    match result {
        Ok(cursor) => cursor,
        Err(error) => {
            tracing::info!(
                selector = %selector.name().to_string_lossy(),
                exception = ?error,
                "screenshot private cursor unavailable; using public fallback"
            );
            None
        }
    }
}

fn cursor_of(kind: CursorKind) -> Retained<NSCursor> {
    match kind {
        CursorKind::Cross => NSCursor::crosshairCursor(),
        CursorKind::Text => NSCursor::IBeamCursor(),
        CursorKind::Move => {
            private_cursor(sel!(_moveCursor)).unwrap_or_else(NSCursor::openHandCursor)
        }
        CursorKind::SizeNwse => private_cursor(sel!(_windowResizeNorthWestSouthEastCursor))
            .unwrap_or_else(NSCursor::crosshairCursor),
        CursorKind::SizeNesw => private_cursor(sel!(_windowResizeNorthEastSouthWestCursor))
            .unwrap_or_else(NSCursor::crosshairCursor),
        // 替代 API（`frameResizeCursorFromPosition:inDirections:`）要 macOS 15，最低支持 12。
        #[allow(deprecated)]
        CursorKind::SizeWe => NSCursor::resizeLeftRightCursor(),
        #[allow(deprecated)]
        CursorKind::SizeNs => NSCursor::resizeUpDownCursor(),
        CursorKind::Arrow => NSCursor::arrowCursor(),
    }
}

/// 换成这种指针（主线程）。
pub(super) fn set(kind: CursorKind) {
    cursor_of(kind).set();
}

#[cfg(test)]
mod tests {
    use super::*;

    // NSCursor 的公开类方法只许在主线程调（测试线程不是），这里只验私有指针的探测不会出错。
    #[test]
    fn missing_private_cursors_fall_back() {
        assert!(private_cursor(sel!(noSuchCursorForStablEdge)).is_none());
    }

    /// §73：macOS 27 上 `_moveCursor` 一调就抛异常，必须接住当作没有（旧系统上则取到指针）；
    /// 两次取的结果一致（第二次走缓存）。这里只要不 abort 就算过。
    #[test]
    fn throwing_private_cursor_is_caught_and_cached() {
        let first = private_cursor(sel!(_moveCursor)).is_some();
        let second = private_cursor(sel!(_moveCursor)).is_some();
        assert_eq!(first, second);
    }
}
