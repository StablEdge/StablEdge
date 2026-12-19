//! 安全读取 WebView 当前 URL（保护清单 §49）。
//!
//! 宿主里凡是要读 WebView 当前地址的地方都走 [`current`]，不要直接调 `Webview::url()`。
//!
//! macOS：wry 0.54 的 `url_from_webview` 对 `WKWebView.URL` 直接 `unwrap()`。没加载过任何页面的
//! WebView（编辑器「新建网页」后停在空白页的标签）`URL` 为 nil，`Webview::url()` 会在主线程
//! panic；tao 接住后结束事件循环，App 直接退出，系统不出崩溃报告。实际触发：在新标签的地址栏
//! 回车、点快捷域名（`browser_tab_navigate` 先读当前 URL 判断要不要强制刷新）。这里改成在主线程
//! 自己读 `WKWebView.URL`，nil 时返回 `None`。
//!
//! 其它平台（domode / Windows）：照旧 `Webview::url().ok()`，行为不变。

use tauri::{Runtime, Webview};
use url::Url;

/// WebView 当前 URL；没加载过页面、取不到或解析失败时为 `None`。
#[cfg(not(target_os = "macos"))]
pub(crate) fn current<R: Runtime>(webview: &Webview<R>) -> Option<Url> {
    webview.url().ok()
}

/// 等主线程回读的上限。正常是微秒级；主线程卡住时按「取不到」处理，调用方都有这条分支。
#[cfg(target_os = "macos")]
const MAIN_THREAD_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// WebView 当前 URL；没加载过页面、取不到或解析失败时为 `None`。
///
/// 在主线程调用时 tauri 直接同步执行 `with_webview` 的闭包（`send_user_message`），不会自锁。
#[cfg(target_os = "macos")]
pub(crate) fn current<R: Runtime>(webview: &Webview<R>) -> Option<Url> {
    let (tx, rx) = std::sync::mpsc::sync_channel::<Option<String>>(1);
    let posted = webview.with_webview(move |platform| {
        // SAFETY: 闭包由 tauri 在主线程执行，`platform.inner()` 是这个 WebView 存活的 WKWebView*。
        let absolute = unsafe { read_absolute_url(platform.inner().cast()) };
        let _ = tx.send(absolute);
    });
    if posted.is_err() {
        return None;
    }
    let absolute = rx.recv_timeout(MAIN_THREAD_WAIT).ok().flatten()?;
    Url::parse(&absolute).ok()
}

/// # Safety
/// 只能在主线程调用；`raw` 为空或指向存活的 `WKWebView`。
#[cfg(target_os = "macos")]
unsafe fn read_absolute_url(raw: *mut objc2_web_kit::WKWebView) -> Option<String> {
    let webview = unsafe { raw.as_ref() }?;
    // `URL` 为 nil 正是 wry 会 panic 的情况，这里如实返回 None。
    let url = unsafe { webview.URL() }?;
    url.absoluteString().map(|s| s.to_string())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    /// 守护：宿主源码里不许再直接 `webview.url()`（mac 上空白标签会 panic 退出，清单 §49）。
    /// 去掉注释行和空白后匹配，跨行的链式写法也能抓到；本文件的非 mac 实现除外。
    #[test]
    fn no_direct_webview_url_calls() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = Vec::new();
        visit(&src, &mut offenders);
        assert!(
            offenders.is_empty(),
            "改用 crate::webview_url::current 读 WebView 当前 URL：{offenders:?}"
        );
    }

    fn visit(dir: &Path, offenders: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                visit(&path, offenders);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("rs")
                || path.file_name().and_then(|n| n.to_str()) == Some("webview_url.rs")
            {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let compact: String = text
                .lines()
                .filter(|line| !line.trim_start().starts_with("//"))
                .flat_map(str::chars)
                .filter(|c| !c.is_whitespace())
                .collect();
            if compact.contains("webview.url()") {
                offenders.push(path.display().to_string());
            }
        }
    }
}
