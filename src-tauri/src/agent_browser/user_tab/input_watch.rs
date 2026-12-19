//! 用户接手检测：agent 正在操作某个用户标签时，用户在该页面里**亲手**点击或按键就算接手。
//!
//! ## 为什么不用 WebView2 `GotFocus`
//! wry 的容器窗口收到 `WM_SETFOCUS` 会把焦点转给 WebView（wry-0.54.4 `webview2/mod.rs`
//! :192-198），创建时 `focused` 与 `Webview::focus()` 都会 `MoveFocus(PROGRAMMATIC)`
//! （:547、:1488），宿主切标签 / 前进后退也主动 focus。`GotFocus` 在这些场景都会触发，
//! 切标签、看页面就会被误判为接手，所以不能用。
//!
//! ## 方案：Win32 低级输入钩子
//! 只在有进行中的租约时，在一条专用线程（自带消息泵，低级钩子必须挂在有消息泵的线程上）
//! 安装 `WH_MOUSE_LL` / `WH_KEYBOARD_LL`：
//! - 鼠标只认左 / 右 / 中键按下，且 `LLMHF_INJECTED` 未置位；`WindowFromPoint` 的落点必须是
//!   目标容器 HWND（`ICoreWebView2Controller::ParentWindow`）本身或其子窗口；
//! - 键盘只认 `WM_KEYDOWN` / `WM_SYSKEYDOWN`，且 `LLKHF_INJECTED` 未置位；前台线程的焦点
//!   窗口（`GetGUIThreadInfo.hwndFocus`）必须在目标容器内。
//!
//! agent 自己的输入走 CDP `Input.dispatch*` / `Input.insertText`，在渲染器内部合成，不经过
//! OS 输入队列，钩子收不到，天然不会被当成接手；切标签、程序 focus 不产生按下事件，也不算。
//! 不开 IPC / WebMessage。判定逻辑是下面的纯函数，平台代码只负责取数。

use std::time::Duration;

/// 取容器 HWND 的等待上限。
pub const HWND_QUERY_TIMEOUT: Duration = Duration::from_secs(5);

/// 钩子看到的一次输入（平台无关的抽象，便于单测）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputKind {
    /// 左 / 右 / 中键按下。
    PointerDown,
    /// 键按下（含系统键）。
    KeyDown,
    /// 其它（移动、滚轮、抬起、焦点变化等）。
    Other,
}

/// 纯函数：这次输入是否算用户接手。`inside_target` 为落点 / 焦点窗口是否在目标容器内。
pub fn is_takeover(kind: InputKind, injected: bool, inside_target: bool) -> bool {
    matches!(kind, InputKind::PointerDown | InputKind::KeyDown) && !injected && inside_target
}

/// 纯函数：找出 `hwnd` 所在的目标标签。`contains(container, hwnd)` 判断包含关系
/// （平台实现为「相等或 `IsChild`」）。
pub fn owner_of(
    hwnd: isize,
    targets: &[(String, isize)],
    contains: impl Fn(isize, isize) -> bool,
) -> Option<String> {
    if hwnd == 0 {
        return None;
    }
    targets
        .iter()
        .find(|(_, container)| *container != 0 && contains(*container, hwnd))
        .map(|(tab, _)| tab.clone())
}

#[cfg(windows)]
pub use win::{container_hwnd, set_targets};
// macOS：NSEvent 本地监听 + 视图链命中（保护清单 §86）。
#[cfg(target_os = "macos")]
pub use mac::{container_hwnd, set_targets};

#[cfg(not(any(windows, target_os = "macos")))]
pub fn set_targets(targets: Vec<(String, isize)>, on_takeover: fn(String)) {
    let _ = (targets, on_takeover);
}

#[cfg(not(any(windows, target_os = "macos")))]
pub async fn container_hwnd(webview: tauri::Webview) -> Option<isize> {
    let _ = webview;
    None
}

#[cfg(windows)]
#[path = "input_watch_win.rs"]
mod win;

#[cfg(target_os = "macos")]
#[path = "input_watch_macos.rs"]
mod mac;

#[cfg(test)]
mod tests {
    use super::*;

    const CONTAINER: isize = 100;
    const PAGE_CHILD: isize = 101;
    const EDITOR_TAB_STRIP: isize = 7;

    fn targets() -> Vec<(String, isize)> {
        vec![("b1".to_string(), CONTAINER)]
    }

    /// 测试用包含关系：容器本身或其页面子窗口。
    fn contains(container: isize, hwnd: isize) -> bool {
        hwnd == container || (container == CONTAINER && hwnd == PAGE_CHILD)
    }

    fn takeover_of(kind: InputKind, injected: bool, hwnd: isize) -> Option<String> {
        let owner = owner_of(hwnd, &targets(), contains);
        is_takeover(kind, injected, owner.is_some()).then(|| owner.unwrap())
    }

    #[test]
    fn switching_tabs_is_not_takeover() {
        // 用户点编辑区标签栏切标签：落点在主窗口，不在页面容器内。
        assert_eq!(
            takeover_of(InputKind::PointerDown, false, EDITOR_TAB_STRIP),
            None
        );
        // 切过去后宿主程序 focus WebView：只有焦点变化，没有按下事件。
        assert_eq!(takeover_of(InputKind::Other, false, PAGE_CHILD), None);
        // 用户只是看页面：移动鼠标 / 滚轮。
        assert_eq!(takeover_of(InputKind::Other, false, CONTAINER), None);
    }

    #[test]
    fn clicking_page_is_takeover() {
        assert_eq!(
            takeover_of(InputKind::PointerDown, false, PAGE_CHILD),
            Some("b1".into())
        );
        assert_eq!(
            takeover_of(InputKind::KeyDown, false, PAGE_CHILD),
            Some("b1".into())
        );
    }

    #[test]
    fn injected_input_is_not_takeover() {
        assert_eq!(takeover_of(InputKind::PointerDown, true, PAGE_CHILD), None);
        assert_eq!(takeover_of(InputKind::KeyDown, true, PAGE_CHILD), None);
    }

    #[test]
    fn unknown_or_null_windows_have_no_owner() {
        assert_eq!(owner_of(0, &targets(), contains), None);
        assert_eq!(owner_of(PAGE_CHILD, &[("b2".into(), 0)], contains), None);
    }
}
