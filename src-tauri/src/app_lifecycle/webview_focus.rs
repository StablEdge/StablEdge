//! 窗口经 Alt+Tab / 任务栏切回时，把键盘焦点交还给窗口里最后获焦的 WebView。
//!
//! 为什么需要：启用 tauri `unstable`（多 WebView）后，tauri-runtime-wry 把窗口内容 WebView
//! 也建成子视图（`build_as_child`），而 wry 只给非子视图子类化父窗口、在 `WM_SETFOCUS` 时
//! `MoveFocus`。于是窗口被系统激活时键盘焦点停在顶层 HWND，网页收不到按键：输入框光标消失、
//! 打字没反应，点一下网页才恢复（点击时 WebView2 自己获焦）。tauri 对这种"直接激活窗口"
//! 只补发 `WindowEvent::Focused(true)`（见 tauri-runtime-wry 的 `TaoWindowEvent::Focused` 分支）。
//!
//! 做法：用 WebView2 `GotFocus` 记下每个窗口最后获焦的 WebView；窗口获焦后若焦点仍停在顶层窗口
//! 本身，就把焦点交还给它。WebView2 `MoveFocus` 会恢复页面里原先聚焦的元素（如聊天输入框）。
//!
//! macOS：同样启用多 WebView 后，窗口内容 WebView 也是 `addSubview` 加进去的子视图，
//! wry 只对非子视图 `makeFirstResponder`，窗口的 `initialFirstResponder` 是 tao 自己的
//! 内容视图；tao 改 `styleMask`（可缩放 / 装饰等）时也会把首响应者强行设回该视图，
//! 浏览器标签隐藏时首响应者会退回 NSWindow。这些情况下按键同样进不了网页。AppKit 在
//! Cmd+Tab 切回时保留原首响应者，所以只在「首响应者不在任何 WKWebView 内」时交还；
//! `Webview::set_focus` 在 mac 上就是 `makeFirstResponder(WKWebView)`。mac 没有 GotFocus
//! 回调，不记录最后获焦的 WebView，一律交还给窗口自己的内容 WebView。
//! 交还流程结束后（不论是否真的交还）转给 `webview_position::after_focus_settled` 补发父窗口位置通知：
//! `Focused(true)` 那次通知早于 `MoveFocus`，输入法锚点要在焦点落定之后再刷新一次。
//! 另外 `GotFocus` 回调里对真正获焦的那个 WebView 当场补发一次（按事件，不猜时间）。
//!
//! 不做「再来一次原生焦点往返」（SetFocus 顶层后再 MoveFocus）：那会让页面真的失焦一次，
//! 前端拦不住（菜单按 window blur 收起、输入框 onBlur 提交、岛按原生失焦收起），往返期间的按键
//! 还会打到顶层窗口上丢掉；输入法上下文在 msedgewebview2 浏览器进程的线程上，本进程的
//! `ImmSetCandidateWindow` 也够不到。输入法重关联交给前端 `src/features/ime-anchor/`。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use tauri::{AppHandle, Manager, Runtime, Webview, Window};

const PLUGIN_NAME: &str = "webview-focus";
const LOG_TARGET: &str = "stabledge::webview_focus";

/// 窗口 label → 该窗口最后获焦的 WebView label。
static LAST_FOCUSED: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Mutex::default);

/// 给每个新建的 WebView（窗口内容与内嵌浏览器标签）挂上获焦记录。
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_webview_ready(|webview| track(&webview))
        .build()
}

/// `Focused(true)`：焦点停在顶层窗口时交还给最后获焦的 WebView。
///
/// 经 async 任务再投递回主线程：在主线程上直接 `run_on_main_thread` 会同步执行。推迟一拍后，
/// 若这次激活来自点击某个 WebView，它已自然获焦，`focus_stranded_on` 不成立就不再插手。
pub(crate) fn on_window_focused<R: Runtime>(window: &Window<R>) {
    ime_trace!(LOG_TARGET, "window focused, scheduling focus restore"; window = %window.label());
    let focused_at = Instant::now();
    let window = window.clone();
    crate::runtime::spawn_background(async move {
        let app = window.app_handle().clone();
        let task_app = app.clone();
        let scheduled = app.run_on_main_thread(move || {
            let restored = restore(&task_app, &window, focused_at);
            super::webview_position::after_focus_settled(&window, restored);
        });
        if let Err(error) = scheduled {
            ime_warn!(LOG_TARGET, "schedule focus restore failed"; error = %error);
        }
    });
}

/// 窗口销毁后丢弃它的记录，避免同名新窗口沿用。
pub(crate) fn forget_window(window: &str) {
    if let Ok(mut map) = LAST_FOCUSED.lock() {
        map.remove(window);
    }
}

/// 只有 Windows 的 GotFocus 回调会记录；macOS 不记录，见模块注释。
#[cfg(any(windows, test))]
fn note(window: &str, webview: &str) {
    if let Ok(mut map) = LAST_FOCUSED.lock() {
        map.insert(window.to_owned(), webview.to_owned());
    }
}

fn recorded(window: &str) -> Option<String> {
    LAST_FOCUSED.lock().ok()?.get(window).cloned()
}

/// 要交还焦点的 WebView：记录的那个仍在本窗口里就用它，否则回到窗口自己的内容 WebView
/// （与窗口同 label）。浏览器标签隐藏时宿主会把焦点交回主 WebView，记录随之更新。
fn restore_target(
    window: &str,
    recorded: Option<String>,
    in_window: impl Fn(&str) -> bool,
) -> String {
    recorded
        .filter(|label| in_window(label))
        .unwrap_or_else(|| window.to_owned())
}

/// 把焦点交还给最后获焦的 WebView；返回是否真的交还了。
///
/// 在主线程上 `set_focus` 同步执行 `MoveFocus`（tauri-runtime-wry 在主线程上直接处理消息），
/// 所以返回时焦点已在 WebView 里，调用方紧接着补发位置通知即在焦点落定之后。
fn restore<R: Runtime>(app: &AppHandle<R>, window: &Window<R>, focused_at: Instant) -> bool {
    let label = window.label();
    // 取证：从 `Focused(true)` 到主线程真正处理交还的耗时。
    let after_ms = u64::try_from(focused_at.elapsed().as_millis()).unwrap_or(u64::MAX);
    if !focus_stranded_on(window) {
        ime_trace!(LOG_TARGET, "focus not stranded, skip restore"; window = %label, after_ms = after_ms);
        return false;
    }
    let target = restore_target(label, recorded(label), |candidate| {
        app.get_webview(candidate)
            .is_some_and(|webview| webview.window().label() == label)
    });
    let Some(webview) = app.get_webview(&target) else {
        ime_trace!(LOG_TARGET, "restore target missing"; window = %label, webview = %target);
        return false;
    };
    // tauri `Webview::set_focus` 在 Windows 上就是 `MoveFocus(PROGRAMMATIC)`。
    match webview.set_focus() {
        Ok(()) => {
            ime_trace!(
                LOG_TARGET,
                "focus restored (MoveFocus ok)";
                window = %label,
                webview = %target,
                after_ms = after_ms
            );
            true
        }
        Err(error) => {
            ime_warn!(
                LOG_TARGET,
                "restore webview focus failed (MoveFocus)";
                window = %label,
                webview = %target,
                error = %error
            );
            false
        }
    }
}

#[cfg(windows)]
fn focus_stranded_on<R: Runtime>(window: &Window<R>) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetFocus;
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    // SAFETY: GetFocus 只读取调用线程的焦点窗口；本函数只在主（UI）线程上调用。
    let focused = unsafe { GetFocus() };
    focused.0 == hwnd.0
}

/// macOS：首响应者是 NSWindow 本身、tao 内容视图等任何不在 WKWebView（含其子视图）
/// 里的对象时，键盘事件到不了网页，视为焦点滞留。
#[cfg(target_os = "macos")]
fn focus_stranded_on<R: Runtime>(window: &Window<R>) -> bool {
    use objc2::runtime::NSObjectProtocol;
    use objc2::ClassType;
    use objc2_app_kit::{NSView, NSWindow};
    use objc2_web_kit::WKWebView;

    let Ok(ptr) = window.ns_window() else {
        return false;
    };
    if ptr.is_null() {
        return false;
    }
    // SAFETY: `ns_window` 交出的是该 tauri 窗口存活的 NSWindow；本函数只在主线程调用（`restore`
    // 经 `run_on_main_thread` 投递）。
    let ns_window: &NSWindow = unsafe { &*ptr.cast::<NSWindow>() };
    let Some(responder) = ns_window.firstResponder() else {
        return true;
    };
    // 不是视图（通常就是 NSWindow 本身）：按键不会进网页。
    let Ok(mut view) = responder.downcast::<NSView>() else {
        return true;
    };
    loop {
        if view.isKindOfClass(WKWebView::class()) {
            return false;
        }
        // SAFETY: 返回值是 Retained，持有期间父视图存活；主线程访问。
        match unsafe { view.superview() } {
            Some(parent) => view = parent,
            None => return true,
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn focus_stranded_on<R: Runtime>(_window: &Window<R>) -> bool {
    false
}

#[cfg(windows)]
fn track<R: Runtime>(webview: &Webview<R>) {
    let handle = webview.clone();
    let label = webview.label().to_owned();
    let scheduled = webview.with_webview(move |platform| {
        use webview2_com::FocusChangedEventHandler;
        let handler = FocusChangedEventHandler::create(Box::new(move |sender, _| {
            let window = handle.window();
            note(window.label(), handle.label());
            ime_trace!(
                LOG_TARGET,
                "webview got focus";
                window = %window.label(),
                webview = %handle.label()
            );
            // 键盘焦点刚落进这个 WebView（MoveFocus 或点击）：此时补发的位置通知一定在焦点落定之后。
            if let Some(controller) = sender {
                super::webview_position::notify_controller(
                    &controller,
                    handle.label(),
                    super::webview_position::NotifyReason::WebviewGotFocus,
                );
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: with_webview 的闭包在 UI 线程执行，controller 在此期间有效。
        let added = unsafe { platform.controller().add_GotFocus(&handler, &mut token) };
        if let Err(error) = added {
            ime_warn!(LOG_TARGET, "add GotFocus handler failed"; error = %error);
        }
    });
    if let Err(error) = scheduled {
        ime_warn!(LOG_TARGET, "track webview focus failed"; webview = %label, error = %error);
    }
}

/// macOS / 其它平台没有 WebView 级获焦回调，不记录；`restore_target` 回退到窗口内容 WebView。
#[cfg(not(windows))]
fn track<R: Runtime>(_webview: &Webview<R>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_recorded_webview_still_in_window() {
        let target = restore_target("main", Some("browser-tab-g1-a".into()), |_| true);
        assert_eq!(target, "browser-tab-g1-a");
    }

    #[test]
    fn falls_back_to_window_content_when_record_gone_or_moved() {
        assert_eq!(
            restore_target("main", Some("browser-tab-g1-a".into()), |_| false),
            "main"
        );
        assert_eq!(
            restore_target("workspace-1-1", None, |_| true),
            "workspace-1-1"
        );
    }

    #[test]
    fn records_per_window_and_forgets_on_destroy() {
        note("test-window-a", "test-window-a");
        note("test-window-b", "browser-tab-g1-x");
        note("test-window-a", "browser-tab-g1-y");
        assert_eq!(
            recorded("test-window-a").as_deref(),
            Some("browser-tab-g1-y")
        );
        assert_eq!(
            recorded("test-window-b").as_deref(),
            Some("browser-tab-g1-x")
        );
        forget_window("test-window-a");
        assert_eq!(recorded("test-window-a"), None);
        forget_window("test-window-b");
    }
}
