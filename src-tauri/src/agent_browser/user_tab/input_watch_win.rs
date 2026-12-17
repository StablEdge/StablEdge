//! [`super`] 的 Windows 实现：专用线程上的低级鼠标 / 键盘钩子。
//!
//! 钩子回调必须很快返回（系统 `LowLevelHooksTimeout`），这里只做 `WindowFromPoint` /
//! `GetGUIThreadInfo` / `IsChild` 三个同步查询，命中后把标签 id 交给回调（回调自己
//! 派发到 async 运行时），并且一律 `CallNextHookEx` 放行输入，不吞事件。

use super::{is_takeover, owner_of, InputKind, HWND_QUERY_TIMEOUT};
use std::sync::Mutex;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetGUIThreadInfo, GetMessageW, IsChild, PostThreadMessageW, SetWindowsHookExW,
    UnhookWindowsHookEx, WindowFromPoint, GUITHREADINFO, HC_ACTION, KBDLLHOOKSTRUCT,
    LLKHF_INJECTED, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN,
    WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_QUIT, WM_RBUTTONDOWN, WM_SYSKEYDOWN,
};

/// 钩子线程共享的状态（钩子回调没有上下文参数，只能走静态量）。
struct Shared {
    targets: Vec<(String, isize)>,
    on_takeover: Option<fn(String)>,
    /// 钩子线程 id；`None` 表示未运行。
    thread: Option<u32>,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared {
    targets: Vec::new(),
    on_takeover: None,
    thread: None,
});

/// 更新要监听的标签（`(tab_id, 容器 HWND)`）。非空且未运行时起线程装钩子；为空时卸钩子退线程。
pub fn set_targets(targets: Vec<(String, isize)>, on_takeover: fn(String)) {
    let Ok(mut shared) = SHARED.lock() else {
        return;
    };
    shared.targets = targets;
    shared.on_takeover = Some(on_takeover);
    match (shared.targets.is_empty(), shared.thread) {
        (false, None) => {
            let (tx, rx) = std::sync::mpsc::channel::<u32>();
            let spawned = std::thread::Builder::new()
                .name("stabledge-user-tab-input-watch".into())
                .spawn(move || hook_thread(tx));
            if spawned.is_ok() {
                shared.thread = rx.recv_timeout(HWND_QUERY_TIMEOUT).ok();
            }
        }
        (true, Some(thread)) => {
            shared.thread = None;
            // SAFETY: 向自己创建的线程投递 WM_QUIT；线程已退出时调用失败，忽略即可。
            let _ = unsafe { PostThreadMessageW(thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
        }
        _ => {}
    }
}

fn hook_thread(ready: std::sync::mpsc::Sender<u32>) {
    // SAFETY: 本线程自有消息泵；钩子过程是本模块的 `extern "system"` 函数，进程内有效。
    unsafe {
        let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0);
        let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), None, 0);
        if mouse.is_err() || keyboard.is_err() {
            tracing::warn!(target: "stabledge::agent_browser", "install user-tab input hooks failed");
        }
        let _ = ready.send(GetCurrentThreadId());
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
        if let Ok(h) = mouse {
            let _ = UnhookWindowsHookEx(h);
        }
        if let Ok(h) = keyboard {
            let _ = UnhookWindowsHookEx(h);
        }
    }
}

fn contains(container: isize, hwnd: isize) -> bool {
    let (c, h) = (HWND(container as *mut _), HWND(hwnd as *mut _));
    // SAFETY: IsChild 只读窗口树，句柄失效时返回 FALSE。
    hwnd == container || unsafe { IsChild(c, h) }.as_bool()
}

/// 在钩子回调里判定；锁被占用时放弃本次（不阻塞系统输入）。
fn judge(kind: InputKind, injected: bool, hwnd: isize) {
    let (owner, callback) = match SHARED.try_lock() {
        Ok(shared) => (
            owner_of(hwnd, &shared.targets, contains),
            shared.on_takeover,
        ),
        Err(_) => return,
    };
    if let (Some(tab), Some(callback)) = (owner, callback) {
        if is_takeover(kind, injected, true) {
            callback(tab);
        }
    }
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let kind = match wparam.0 as u32 {
            WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN => InputKind::PointerDown,
            _ => InputKind::Other,
        };
        if kind == InputKind::PointerDown {
            // SAFETY: HC_ACTION 时 lparam 指向系统提供的 MSLLHOOKSTRUCT。
            let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
            let pt = POINT {
                x: info.pt.x,
                y: info.pt.y,
            };
            let hwnd = WindowFromPoint(pt).0 as isize;
            judge(kind, info.flags & LLMHF_INJECTED != 0, hwnd);
        }
    }
    CallNextHookEx(None, code, wparam, lparam)
}

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && matches!(wparam.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN) {
        // SAFETY: HC_ACTION 时 lparam 指向系统提供的 KBDLLHOOKSTRUCT。
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let mut gui = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        // idthread=0：前台线程的焦点窗口。
        let focus = if GetGUIThreadInfo(0, &mut gui).is_ok() {
            gui.hwndFocus.0 as isize
        } else {
            0
        };
        let injected = (info.flags & LLKHF_INJECTED).0 != 0;
        judge(InputKind::KeyDown, injected, focus);
    }
    CallNextHookEx(None, code, wparam, lparam)
}

/// 取用户标签 WebView 的容器 HWND（`ICoreWebView2Controller::ParentWindow`）。
pub async fn container_hwnd(webview: tauri::Webview) -> Option<isize> {
    crate::agent_browser::capture::run_blocking("user tab hwnd", move || {
        let (tx, rx) = std::sync::mpsc::channel::<isize>();
        let dispatched = webview.with_webview(move |platform| {
            let mut hwnd = HWND::default();
            // SAFETY: with_webview 派发的 UI 线程闭包内，controller 有效。
            if unsafe { platform.controller().ParentWindow(&mut hwnd) }.is_ok() {
                let _ = tx.send(hwnd.0 as isize);
            }
        });
        Ok(dispatched
            .ok()
            .and_then(|()| rx.recv_timeout(HWND_QUERY_TIMEOUT).ok()))
    })
    .await
    .ok()
    .flatten()
}
