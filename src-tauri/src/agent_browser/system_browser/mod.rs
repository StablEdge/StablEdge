//! 只读用户的**系统浏览器**（Edge / Chrome / Firefox …）当前窗口。
//!
//! 岛形态下用户眼前的网页不在我们的进程里：主窗口缩成了小球，用户在自己的浏览器
//! 里看页面。agent 说「这个网页 / 当前页」时，`target="user"` 要读到的就是那扇窗。
//!
//! Chromium 136 起拒绝对默认用户配置开远程调试端口，CDP 附加走不通；浏览器扩展桥
//! 要用户额外安装。第一期走**零安装、只读**的路径：
//!
//! - 定位：`EnumWindows` 按 Z 序找第一个可见的浏览器顶层窗口（前台窗是浏览器则优先）；
//! - URL / 标题 / 正文：Windows UI Automation——地址栏 `Edit` 的 Value、`Document` 的
//!   Name 与 `TextPattern` 全文（渲染后的**可见文本**，不是 DOM）；
//! - 截图：`PrintWindow(PW_RENDERFULLCONTENT)` 直接抓浏览器窗口。
//!
//! 本模块**没有任何写路径**：不点击、不输入、不导航；密码框的值 UIA 本身就拿不到。
//! 平台实现在 [`windows`]（仅 Windows）；其它平台返回 `Unsupported`。纯函数（进程名 →
//! 浏览器名、URL 补 scheme、标题去后缀、截断）留在本文件便于单测。

// pub(crate)：授权向导按 `DIALECTS` 询问浏览器的自动化授权（commands/system_privacy，保护清单 §36）。
#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg(target_os = "macos")]
mod macos_capture;
// Firefox 没有 AppleScript 字典，走辅助功能 AX API（§92）。
#[cfg(target_os = "macos")]
mod macos_firefox;
#[cfg(target_os = "windows")]
mod windows;

use super::AgentBrowserError;

/// 系统浏览器当前页的只读快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SystemPage {
    /// 浏览器顶层窗口句柄（作为 `tab_id` 的稳定标识：`system:<hwnd>`）。
    pub hwnd: isize,
    /// 浏览器产品名（`Microsoft Edge` / `Google Chrome` / …）。
    pub browser: String,
    pub url: String,
    pub title: String,
    pub text: String,
}

/// 系统浏览器窗口的定位结果（不含正文）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrowserWindow {
    pub hwnd: isize,
    pub browser: &'static str,
    pub title: String,
}

/// 单次读取（含 UIA 首次接入）的上限。大页面首次连接可访问性树要 1–3 秒。
pub const READ_TIMEOUT_SECS: u64 = 10;

/// 单次窗口截图（`PrintWindow` + 编码 PNG）的上限。`PrintWindow` 会同步等目标窗口重绘，
/// 浏览器假死时可能不返回。取 20s：与工作区 WebView2 快照 `CAPTURE_TIMEOUT` 对齐，
/// 并明显短于 sidecar 截图 HTTP 超时（40s），保证对方拿到的是结构化超时而非连接断开。
pub const CAPTURE_TIMEOUT_SECS: u64 = 20;

/// 已知浏览器进程名 → 产品名。只认这些：任何 Chromium 壳（Electron 应用）都有
/// `Chrome_WidgetWin_1` 类名，不能只凭类名认定是浏览器。
const KNOWN_BROWSERS: &[(&str, &str)] = &[
    ("msedge.exe", "Microsoft Edge"),
    ("chrome.exe", "Google Chrome"),
    ("brave.exe", "Brave"),
    ("vivaldi.exe", "Vivaldi"),
    ("opera.exe", "Opera"),
    ("firefox.exe", "Firefox"),
];

/// 浏览器顶层窗口类名（Chromium 系与 Firefox）。
const BROWSER_WINDOW_CLASSES: &[&str] = &["Chrome_WidgetWin_1", "MozillaWindowClass"];

/// 进程可执行文件名（任意大小写，可带路径）→ 浏览器产品名。
pub fn browser_from_process(image_path: &str) -> Option<&'static str> {
    let file = image_path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(image_path)
        .to_ascii_lowercase();
    KNOWN_BROWSERS
        .iter()
        .find(|(exe, _)| *exe == file)
        .map(|(_, name)| *name)
}

/// 窗口类名是否是浏览器顶层窗。
pub fn is_browser_window_class(class_name: &str) -> bool {
    BROWSER_WINDOW_CLASSES.contains(&class_name)
}

/// 地址栏文本 → 规范 URL。浏览器地址栏常省略 `https://`；搜索词等非 URL 返回 `None`。
pub fn normalize_address(raw: &str) -> Option<String> {
    let value = raw.trim();
    if value.is_empty() || value.chars().any(char::is_whitespace) {
        return None;
    }
    let lowered = value.to_ascii_lowercase();
    let has_scheme = lowered
        .split_once("://")
        .map(|(scheme, _)| {
            !scheme.is_empty()
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        })
        .unwrap_or(false);
    if has_scheme || lowered.starts_with("about:") || lowered.starts_with("edge://") {
        return Some(value.to_string());
    }
    let host = value.split(['/', '?', '#']).next().unwrap_or(value);
    let looks_like_host = host == "localhost"
        || host.starts_with("localhost:")
        || (host.contains('.') && !host.starts_with('.') && !host.ends_with('.'));
    looks_like_host.then(|| format!("https://{value}"))
}

/// 窗口标题去掉浏览器后缀（`页面标题 - Microsoft Edge`）。Edge 的后缀里夹着零宽空格。
pub fn strip_title_suffix(window_title: &str, browser: &str) -> String {
    let cleaned: String = window_title
        .chars()
        .filter(|c| !matches!(c, '\u{200B}' | '\u{200E}' | '\u{200F}'))
        .collect();
    let browser_words: Vec<&str> = browser.split_whitespace().collect();
    match cleaned.rsplit_once(" - ") {
        Some((head, tail))
            if browser_words
                .iter()
                .any(|w| tail.to_ascii_lowercase().contains(&w.to_ascii_lowercase())) =>
        {
            head.trim().to_string()
        }
        _ => cleaned.trim().to_string(),
    }
}

/// 按字符数截断并压掉连续空白行（UIA 全文里空行很多）。
pub fn tidy_text(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut blank_run = 0usize;
    let mut count = 0usize;
    for line in raw.lines() {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            blank_run += 1;
            if blank_run > 1 {
                continue;
            }
        } else {
            blank_run = 0;
        }
        for ch in trimmed.chars() {
            if count >= max_chars {
                return out;
            }
            out.push(ch);
            count += 1;
        }
        if count >= max_chars {
            return out;
        }
        out.push('\n');
        count += 1;
    }
    out.trim_end().to_string()
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn unsupported() -> AgentBrowserError {
    AgentBrowserError::Unsupported(
        "读取用户系统浏览器当前仅支持 Windows（UI Automation）与 macOS（AppleScript）".to_string(),
    )
}

/// 读取用户系统浏览器当前页：URL、标题、可见文本（≤ `max_chars`）。
pub async fn read_page(max_chars: usize) -> Result<SystemPage, AgentBrowserError> {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        #[cfg(target_os = "windows")]
        let fut = tokio::task::spawn_blocking(move || windows::read_page(max_chars));
        #[cfg(target_os = "macos")]
        let fut = tokio::task::spawn_blocking(move || macos::read_page(max_chars));
        match tokio::time::timeout(std::time::Duration::from_secs(READ_TIMEOUT_SECS), fut).await {
            Ok(joined) => joined.map_err(|e| {
                AgentBrowserError::Internal(format!("system browser read join: {e}"))
            })?,
            Err(_) => Err(AgentBrowserError::Timeout(READ_TIMEOUT_SECS)),
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = max_chars;
        Err(unsupported())
    }
}

/// 截取用户系统浏览器当前窗口为 PNG 字节。
pub async fn capture_png() -> Result<(BrowserWindow, Vec<u8>), AgentBrowserError> {
    #[cfg(target_os = "windows")]
    {
        super::capture::run_blocking_with_timeout(
            "system browser capture",
            std::time::Duration::from_secs(CAPTURE_TIMEOUT_SECS),
            windows::capture_png,
        )
        .await
    }
    #[cfg(target_os = "macos")]
    {
        tokio::task::spawn_blocking(macos_capture::capture_png)
            .await
            .map_err(|e| AgentBrowserError::Internal(format!("system browser capture join: {e}")))?
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Err(unsupported())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_known_browser_processes_only() {
        assert_eq!(
            browser_from_process(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
            Some("Microsoft Edge")
        );
        assert_eq!(browser_from_process("CHROME.EXE"), Some("Google Chrome"));
        assert_eq!(browser_from_process("firefox.exe"), Some("Firefox"));
        assert_eq!(browser_from_process(r"D:\apps\Code.exe"), None);
        assert!(is_browser_window_class("Chrome_WidgetWin_1"));
        assert!(!is_browser_window_class("Notepad"));
    }

    #[test]
    fn normalizes_address_bar_values() {
        assert_eq!(
            normalize_address("example.com/path?q=1"),
            Some("https://example.com/path?q=1".to_string())
        );
        assert_eq!(
            normalize_address("http://a.example/x"),
            Some("http://a.example/x".to_string())
        );
        assert_eq!(
            normalize_address("localhost:3000/app"),
            Some("https://localhost:3000/app".to_string())
        );
        assert_eq!(
            normalize_address("about:blank"),
            Some("about:blank".to_string())
        );
        assert_eq!(normalize_address("how to cook rice"), None);
        assert_eq!(normalize_address(""), None);
        assert_eq!(normalize_address("查找"), None);
    }

    #[test]
    fn strips_browser_suffix_including_zero_width_space() {
        assert_eq!(
            strip_title_suffix("Rust 文档 - Microsoft\u{200B} Edge", "Microsoft Edge"),
            "Rust 文档"
        );
        assert_eq!(
            strip_title_suffix("A - B - Google Chrome", "Google Chrome"),
            "A - B"
        );
        assert_eq!(
            strip_title_suffix("Just a title", "Firefox"),
            "Just a title"
        );
        assert_eq!(strip_title_suffix("Foo - Bar", "Firefox"), "Foo - Bar");
    }

    #[test]
    fn capture_timeout_is_aligned_and_below_sidecar_http_timeout() {
        /// sidecar `browser_tool_screenshot` 的 HTTP 超时（python/app/security_proxy/browser.py）。
        const SIDECAR_SCREENSHOT_HTTP_TIMEOUT_SECS: u64 = 40;
        const { assert!(CAPTURE_TIMEOUT_SECS < SIDECAR_SCREENSHOT_HTTP_TIMEOUT_SECS) };
        const { assert!(READ_TIMEOUT_SECS <= CAPTURE_TIMEOUT_SECS) };
    }

    #[test]
    fn tidy_text_collapses_blank_runs_and_truncates() {
        let raw = "a\n\n\n\nb   \n\n\nc";
        assert_eq!(tidy_text(raw, 100), "a\n\nb\n\nc");
        assert_eq!(tidy_text("hello world", 5), "hello");
        assert_eq!(tidy_text("", 5), "");
    }
}
