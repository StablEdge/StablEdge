//! 系统通知的「用户正在看这个对话」判定：窗口 → 当前展示的对话，以及前台根窗口判定。
//!
//! `background_only` 的通知只在用户没盯着该对话时弹，需要同时满足两点才算「正在看」：
//! - 窗口可见、未最小化，并且是系统前台窗口的根 owner；
//! - 窗口此刻展示的正是这个对话（前端经 [`desktop_notify_report_view`] 上报）。
//!
//! 前台不用 `Window::is_focused`：Windows 上 tao 的取值是 `is_active && is_focused`，后者只跟
//! 顶层 HWND 的 `WM_SETFOCUS` / `WM_KILLFOCUS`。本仓库启用 tauri `unstable` 多 WebView，
//! 内容 WebView 与浏览器标签都是子 HWND，键盘焦点一进网页顶层就收到 `WM_KILLFOCUS`，
//! 于是窗口明明在最前、用户正盯着对话，`is_focused` 也是 false（见 `app_lifecycle::webview_focus`）。
//! 改为取 `GetForegroundWindow` 的根 owner 与窗口自身的根 owner 比较：子 WebView、WebView2
//! 弹出菜单、系统文件对话框都以本窗口为根，切到别的应用 / 别的工作区窗口则不是。

use crate::commands::error::CommandResult;
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Window};

/// 单个窗口最多登记的展示对话数（聊天区分栏数远小于它，只防异常上报撑大内存）。
const MAX_REPORTED_THREADS: usize = 16;

/// 窗口 label → 该窗口当前展示的对话 id；没在展示任何对话的窗口不在表里。
static DISPLAYED: Mutex<BTreeMap<String, Vec<String>>> = Mutex::new(BTreeMap::new());

fn with_displayed<T>(f: impl FnOnce(&mut BTreeMap<String, Vec<String>>) -> T) -> T {
    let mut guard = DISPLAYED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

/// 判定输入：窗口此刻的可见与前台状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WindowPresence {
    pub visible: bool,
    pub minimized: bool,
    /// 系统前台窗口的根 owner 就是本窗口（子 WebView 抢了键盘焦点也算）。
    pub foreground: bool,
}

/// 用户是否正盯着 `target`：窗口可见、未最小化、在前台，且正展示该对话。
/// 没有目标对话的通知只看窗口是否在前台。
pub(crate) fn is_watching(
    presence: WindowPresence,
    displayed: &[String],
    target: Option<&str>,
) -> bool {
    presence.visible
        && !presence.minimized
        && presence.foreground
        && target.is_none_or(|thread| displayed.iter().any(|shown| shown == thread))
}

fn record(label: &str, mut thread_ids: Vec<String>) {
    thread_ids.retain(|id| !id.is_empty());
    thread_ids.dedup();
    thread_ids.truncate(MAX_REPORTED_THREADS);
    with_displayed(|map| {
        if thread_ids.is_empty() {
            map.remove(label);
        } else {
            map.insert(label.to_owned(), thread_ids);
        }
    });
}

/// 窗口销毁：丢弃它的展示记录，避免同名新窗口沿用旧值而该弹不弹。
pub(crate) fn forget(label: &str) {
    with_displayed(|map| {
        map.remove(label);
    });
}

fn displayed_by(label: &str) -> Vec<String> {
    with_displayed(|map| map.get(label).cloned().unwrap_or_default())
}

/// 正在展示该对话的窗口（按 label 排序）。
pub(crate) fn windows_displaying(thread_id: &str) -> Vec<String> {
    with_displayed(|map| {
        map.iter()
            .filter(|(_, threads)| threads.iter().any(|shown| shown == thread_id))
            .map(|(label, _)| label.clone())
            .collect()
    })
}

/// 前台窗口的根 owner 是否就是本窗口的根 owner；任一句柄为空（0）都不算。
/// 句柄用整数表示，便于脱离 Win32 做单测。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn roots_match(foreground_root: usize, own_root: usize) -> bool {
    foreground_root != 0 && foreground_root == own_root
}

#[cfg(target_os = "windows")]
fn is_foreground_root(window: &Window) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOTOWNER};

    let Ok(own) = window.hwnd() else {
        return false;
    };
    // SAFETY: 两个调用只读系统窗口树，不解引用句柄；句柄失效时返回空 HWND，比较自然为 false。
    let (foreground_root, own_root) = unsafe {
        (
            GetAncestor(GetForegroundWindow(), GA_ROOTOWNER),
            GetAncestor(HWND(own.0), GA_ROOTOWNER),
        )
    };
    roots_match(foreground_root.0 as usize, own_root.0 as usize)
}

/// macOS 的 `is_focused` 取的是 key window，子 WebView 不影响，维持原判定。
#[cfg(not(target_os = "windows"))]
fn is_foreground_root(window: &Window) -> bool {
    window.is_focused().unwrap_or(false)
}

fn presence(window: &Window) -> WindowPresence {
    WindowPresence {
        visible: window.is_visible().unwrap_or(false),
        minimized: window.is_minimized().unwrap_or(true),
        foreground: is_foreground_root(window),
    }
}

/// 有窗口在前台展示目标对话就不打扰；没有目标对话时只看归属窗口是否在前台。
/// 判定以展示该对话的窗口为准，与哪个窗口发起调用无关。
pub(crate) fn user_is_watching(app: &AppHandle, owner: &str, target: Option<&str>) -> bool {
    let candidates = match target {
        Some(thread_id) => windows_displaying(thread_id),
        None => vec![owner.to_owned()],
    };
    candidates.iter().any(|label| {
        app.get_window(label)
            .is_some_and(|window| is_watching(presence(&window), &displayed_by(label), target))
    })
}

/// 上报本窗口当前展示的对话：聊天页各栏的当前对话，岛形态下展开的胶囊对话。
/// 空列表表示没在展示任何对话（停在别的一级页面、对话栏隐藏、岛收成小球）。
#[tauri::command]
#[specta::specta]
pub async fn desktop_notify_report_view(
    window: Window,
    thread_ids: Vec<String>,
) -> CommandResult<()> {
    record(window.label(), thread_ids);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRONT: WindowPresence = WindowPresence {
        visible: true,
        minimized: false,
        foreground: true,
    };

    fn shown(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn foreground_window_showing_the_thread_is_watching() {
        assert!(is_watching(FRONT, &shown(&["th-1"]), Some("th-1")));
        assert!(is_watching(FRONT, &shown(&["th-0", "th-1"]), Some("th-1")));
    }

    #[test]
    fn showing_another_thread_or_nothing_is_not_watching() {
        assert!(!is_watching(FRONT, &shown(&["th-2"]), Some("th-1")));
        assert!(!is_watching(FRONT, &[], Some("th-1")));
    }

    #[test]
    fn background_minimized_or_hidden_window_is_not_watching() {
        let displayed = shown(&["th-1"]);
        let background = WindowPresence {
            foreground: false,
            ..FRONT
        };
        let minimized = WindowPresence {
            minimized: true,
            ..FRONT
        };
        let hidden = WindowPresence {
            visible: false,
            ..FRONT
        };
        for presence in [background, minimized, hidden] {
            assert!(!is_watching(presence, &displayed, Some("th-1")));
        }
    }

    /// 子 WebView 抢走键盘焦点时 `is_focused` 为 false，但前台窗口（子 HWND）的根 owner
    /// 仍是本窗口：判定只看根窗口，所以照样算前台、不弹。
    #[test]
    fn child_webview_holding_keyboard_focus_still_counts_as_foreground() {
        const MAIN_ROOT: usize = 0x1000;
        let foreground_root_of_child_webview = MAIN_ROOT;
        let presence = WindowPresence {
            visible: true,
            minimized: false,
            foreground: roots_match(foreground_root_of_child_webview, MAIN_ROOT),
        };
        assert!(is_watching(presence, &shown(&["th-1"]), Some("th-1")));
    }

    #[test]
    fn other_root_or_null_handle_is_not_foreground() {
        const MAIN_ROOT: usize = 0x1000;
        const OTHER_APP_ROOT: usize = 0x2000;
        assert!(!roots_match(OTHER_APP_ROOT, MAIN_ROOT));
        assert!(!roots_match(0, MAIN_ROOT));
        assert!(!roots_match(0, 0));
    }

    #[test]
    fn notification_without_thread_only_needs_foreground() {
        assert!(is_watching(FRONT, &[], None));
        let background = WindowPresence {
            foreground: false,
            ..FRONT
        };
        assert!(!is_watching(background, &[], None));
    }

    #[test]
    fn reports_replace_and_empty_report_or_destroy_clears() {
        record("test-view-a", shown(&["th-a1", "", "th-a1", "th-a2"]));
        record("test-view-b", shown(&["th-a2"]));
        assert_eq!(displayed_by("test-view-a"), shown(&["th-a1", "th-a2"]));
        assert_eq!(
            windows_displaying("th-a2"),
            shown(&["test-view-a", "test-view-b"])
        );

        record("test-view-a", shown(&["th-a3"]));
        assert!(windows_displaying("th-a1").is_empty());

        record("test-view-a", Vec::new());
        assert!(displayed_by("test-view-a").is_empty());
        assert!(windows_displaying("th-a3").is_empty());

        forget("test-view-b");
        assert!(windows_displaying("th-a2").is_empty());
    }

    #[test]
    fn oversized_report_is_truncated() {
        let many: Vec<String> = (0..MAX_REPORTED_THREADS + 4)
            .map(|index| format!("th-many-{index}"))
            .collect();
        record("test-view-many", many);
        assert_eq!(displayed_by("test-view-many").len(), MAX_REPORTED_THREADS);
        forget("test-view-many");
    }
}
