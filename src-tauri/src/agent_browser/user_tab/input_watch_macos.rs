//! [`super`] 的 macOS 实现（保护清单 §86）：主线程上的 `NSEvent` 本地监听。
//!
//! Windows 用低级钩子 + `WindowFromPoint` / 焦点 HWND 判定落点；mac 对应做法：
//! - 只在有进行中的租约时，用 `+[NSEvent addLocalMonitorForEventsMatchingMask:handler:]` 监听本应用
//!   收到的左 / 右 / 其它键按下与键盘按下（与 Windows 一致：移动、滚轮、抬起不算）；
//! - 鼠标：事件所在窗口的 `contentView` 做 `hitTest:`，命中视图沿 `superview` 链向上，链上有目标
//!   WKWebView 即算点在该标签页面里；键盘：取窗口 `firstResponder`（是 NSView 时）同样沿链判断；
//! - 「目标容器」就是用户标签的 WKWebView 指针（[`container_hwnd`] 取），只拿来和链上视图比地址，
//!   从不解引用，标签关闭后指针悬空也不会出事；
//! - 监听回调一律原样返回事件，不吞输入。
//!
//! Agent 自己的写动作（§75 `user_tab/webkit.rs`）是页面内 JS 合成事件，不经过 NSEvent 队列，天然不会被
//! 当成接手；切标签、程序 focus 不产生按下事件，也不算。mac 上没有可靠的「注入」标志，`injected`
//! 恒为 false（别的进程用 CGEventPost 点进本应用页面时会被当成用户接手，与真人操作无法区分）。

use super::{is_takeover, owner_of, InputKind, HWND_QUERY_TIMEOUT};
use std::cell::RefCell;
use std::ptr::NonNull;
use std::sync::Mutex;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{ClassType, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventType, NSView};
use objc2_foundation::NSObjectProtocol;

/// 沿 superview 链最多向上走几层（正常视图树远小于此，防御异常的环）。
const MAX_VIEW_DEPTH: usize = 64;

/// 监听回调共享的状态（回调没有上下文参数，只能走静态量）。
struct Shared {
    targets: Vec<(String, isize)>,
    on_takeover: Option<fn(String)>,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared {
    targets: Vec::new(),
    on_takeover: None,
});

thread_local! {
    /// 监听 token，只在主线程读写。
    static MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}

/// 更新要监听的标签（`(tab_id, WKWebView 指针)`）。非空且未监听时装监听；为空时撤掉。
/// 装 / 撤在主线程上做，按执行那一刻的目标是否为空决定，先后调用乱序也不会留下多余的监听。
pub fn set_targets(targets: Vec<(String, isize)>, on_takeover: fn(String)) {
    let Ok(mut shared) = SHARED.lock() else {
        return;
    };
    shared.targets = targets;
    shared.on_takeover = Some(on_takeover);
    drop(shared);
    dispatch2::DispatchQueue::main().exec_async(sync_monitor);
}

/// 主线程：让监听的有无与目标是否为空一致。
fn sync_monitor() {
    let want = SHARED
        .lock()
        .map(|shared| !shared.targets.is_empty())
        .unwrap_or(false);
    MONITOR.with(|slot| {
        let mut slot = slot.borrow_mut();
        match (want, slot.is_some()) {
            (true, false) => *slot = install_monitor(),
            (false, true) => {
                if let Some(token) = slot.take() {
                    // SAFETY: token 是 addLocalMonitorForEventsMatchingMask 返回的监听对象，只移除一次。
                    unsafe { NSEvent::removeMonitor(&token) };
                }
            }
            _ => {}
        }
    });
}

fn install_monitor() -> Option<Retained<AnyObject>> {
    let mask = NSEventMask::LeftMouseDown
        | NSEventMask::RightMouseDown
        | NSEventMask::OtherMouseDown
        | NSEventMask::KeyDown;
    let block = block2::RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit 在主线程调用监听块，event 在回调期间有效。
        judge_event(unsafe { event.as_ref() });
        // 原样放行，不吞事件。
        event.as_ptr()
    });
    // SAFETY: 块的返回值是传入的同一个有效事件；监听对象由我们持有到 removeMonitor。
    let token = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) };
    if token.is_none() {
        tracing::warn!(target: "stabledge::agent_browser", "install user-tab input monitor failed");
    }
    token
}

/// 从 `view` 沿 superview 链向上收集各层视图地址（含自身）。
fn ancestor_chain(view: Retained<NSView>) -> Vec<isize> {
    let mut chain = Vec::new();
    let mut current = Some(view);
    while let Some(view) = current {
        chain.push(Retained::as_ptr(&view) as isize);
        if chain.len() >= MAX_VIEW_DEPTH {
            break;
        }
        // SAFETY: 主线程上读视图树。
        current = unsafe { view.superview() };
    }
    chain
}

/// 鼠标落点 / 键盘焦点所在的视图链；不在任何视图里时为空。
fn event_view_chain(event: &NSEvent, kind: InputKind, mtm: MainThreadMarker) -> Vec<isize> {
    let Some(window) = event.window(mtm) else {
        return Vec::new();
    };
    match kind {
        InputKind::PointerDown => {
            let Some(content) = window.contentView() else {
                return Vec::new();
            };
            // hitTest: 的参数在接收者父视图的坐标系里；contentView 的父视图是窗口框架视图。
            let location = event.locationInWindow();
            // SAFETY: 主线程上读视图树。
            let point = match unsafe { content.superview() } {
                Some(frame) => frame.convertPoint_fromView(location, None),
                None => location,
            };
            content
                .hitTest(point)
                .map(ancestor_chain)
                .unwrap_or_default()
        }
        InputKind::KeyDown => {
            let Some(responder) = window.firstResponder() else {
                return Vec::new();
            };
            if !responder.isKindOfClass(NSView::class()) {
                return Vec::new();
            }
            // SAFETY: 上面已确认 firstResponder 是 NSView（或其子类）实例。
            let view = unsafe { Retained::cast_unchecked::<NSView>(responder) };
            ancestor_chain(view)
        }
        InputKind::Other => Vec::new(),
    }
}

fn input_kind(event_type: NSEventType) -> InputKind {
    if event_type == NSEventType::LeftMouseDown
        || event_type == NSEventType::RightMouseDown
        || event_type == NSEventType::OtherMouseDown
    {
        InputKind::PointerDown
    } else if event_type == NSEventType::KeyDown {
        InputKind::KeyDown
    } else {
        InputKind::Other
    }
}

/// 在监听回调里判定；锁被占用时放弃本次（不阻塞输入）。
fn judge_event(event: &NSEvent) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let kind = input_kind(event.r#type());
    if kind == InputKind::Other {
        return;
    }
    let (targets, callback) = match SHARED.try_lock() {
        Ok(shared) if !shared.targets.is_empty() => (shared.targets.clone(), shared.on_takeover),
        _ => return,
    };
    let chain = event_view_chain(event, kind, mtm);
    let Some(&hit) = chain.first() else {
        return;
    };
    let owner = owner_of(hit, &targets, |container, _| chain.contains(&container));
    if let (Some(tab), Some(callback)) = (owner, callback) {
        if is_takeover(kind, false, true) {
            callback(tab);
        }
    }
}

/// 取用户标签的 WKWebView 指针，作为「容器」标识（只比地址，不解引用）。
pub async fn container_hwnd(webview: tauri::Webview) -> Option<isize> {
    crate::agent_browser::capture::run_blocking("user tab view", move || {
        let (tx, rx) = std::sync::mpsc::channel::<isize>();
        let dispatched = webview.with_webview(move |platform| {
            let _ = tx.send(platform.inner() as isize);
        });
        Ok(dispatched
            .ok()
            .and_then(|()| rx.recv_timeout(HWND_QUERY_TIMEOUT).ok())
            .filter(|ptr| *ptr != 0))
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_button_and_key_downs_count() {
        assert_eq!(
            input_kind(NSEventType::LeftMouseDown),
            InputKind::PointerDown
        );
        assert_eq!(
            input_kind(NSEventType::RightMouseDown),
            InputKind::PointerDown
        );
        assert_eq!(
            input_kind(NSEventType::OtherMouseDown),
            InputKind::PointerDown
        );
        assert_eq!(input_kind(NSEventType::KeyDown), InputKind::KeyDown);
        assert_eq!(input_kind(NSEventType::ScrollWheel), InputKind::Other);
        assert_eq!(input_kind(NSEventType::LeftMouseUp), InputKind::Other);
        assert_eq!(input_kind(NSEventType::MouseMoved), InputKind::Other);
    }

    /// 命中视图链上有目标 WKWebView 才算；宿主界面（主 WebView）不算。
    #[test]
    fn owner_is_found_through_the_view_chain() {
        let targets = vec![("b1".to_string(), 0x2000_isize)];
        let page_chain = [0x3000_isize, 0x2000, 0x1000];
        let host_chain = [0x4000_isize, 0x1000];
        let owner = |chain: &[isize]| owner_of(chain[0], &targets, |c, _| chain.contains(&c));
        assert_eq!(owner(&page_chain), Some("b1".into()));
        assert_eq!(owner(&host_chain), None);
    }
}
