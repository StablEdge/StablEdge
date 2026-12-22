//! macOS：清除内嵌浏览器默认身份的缓存 / Cookie（mac 分支专属，保护清单 §80）。
//!
//! Windows 在隐藏 WebView 的 WebView2 Profile 上 `ClearBrowsingData`；mac 上对应物是该 WKWebView
//! 的 `configuration.websiteDataStore`。隐藏 WebView 不绑 `data_store_identifier`，拿到的就是
//! `WKWebsiteDataStore.defaultDataStore`：默认身份的浏览器标签、§74 Cookie 同步用的都是它。
//!
//! 清除维度与 Windows 一一对应，不多清：
//! - 缓存 = 磁盘缓存 + 内存缓存 + Cache Storage（WebView2 的 DISK_CACHE + CACHE_STORAGE）；
//! - Cookie = Cookies。
//!
//! WebKit 接口只能在主线程调用：经 `with_webview` 在主线程发起，完成回调经通道送回，调用线程
//! 超时等待，不在主线程嵌套泵 run loop（同 `agent_browser::cookies::webkit`）。

use super::BrowserDataClearKinds;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2_foundation::{NSDate, NSSet, NSString};
use objc2_web_kit::{
    WKWebView, WKWebsiteDataTypeCookies, WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeFetchCache,
    WKWebsiteDataTypeMemoryCache,
};
use std::sync::mpsc;

/// 前端勾选项对应的 WebKit 数据类型（与 Windows 位掩码同口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DataType {
    DiskCache,
    MemoryCache,
    /// Cache Storage（Service Worker 的 `caches`），对应 WebView2 的 CACHE_STORAGE。
    FetchCache,
    Cookies,
}

fn selected_types(kinds: BrowserDataClearKinds) -> Vec<DataType> {
    let mut types = Vec::new();
    if kinds.cache {
        types.extend([
            DataType::DiskCache,
            DataType::MemoryCache,
            DataType::FetchCache,
        ]);
    }
    if kinds.cookies {
        types.push(DataType::Cookies);
    }
    types
}

fn ns_type(data_type: DataType) -> &'static NSString {
    // SAFETY: WebKit 导出的常量字符串，进程存活期间有效；FetchCache 自 macOS 10.13.4 起提供，
    // 低于本应用支持的最低系统。
    unsafe {
        match data_type {
            DataType::DiskCache => WKWebsiteDataTypeDiskCache,
            DataType::MemoryCache => WKWebsiteDataTypeMemoryCache,
            DataType::FetchCache => WKWebsiteDataTypeFetchCache,
            DataType::Cookies => WKWebsiteDataTypeCookies,
        }
    }
}

/// 在 `webview` 所属的 data store 上清除勾选的数据类型，最多等 `timeout`。
pub(super) fn clear_browsing_data(
    webview: &tauri::Webview,
    kinds: BrowserDataClearKinds,
    timeout: std::time::Duration,
) -> Result<(), String> {
    let types = selected_types(kinds);
    if types.is_empty() {
        return Ok(());
    }
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    webview
        .with_webview(move |platform| {
            // SAFETY: 闭包由 tauri 在主线程执行，`platform.inner()` 是这个隐藏 WebView 存活的 WKWebView*。
            let raw = platform.inner().cast::<WKWebView>();
            let Some(webview) = (unsafe { raw.as_ref() }) else {
                let _ = tx.send(Err("WKWebView pointer is null".to_string()));
                return;
            };
            // SAFETY: 主线程上读取 WKWebView 的配置与 data store。
            let store = unsafe { webview.configuration().websiteDataStore() };
            let names: Vec<&NSString> = types.iter().copied().map(ns_type).collect();
            let set: Retained<NSSet<NSString>> = NSSet::from_slice(&names);
            // distantPast：清除全部时间段的数据（Windows `ClearBrowsingData` 不限时间）。
            let since = NSDate::distantPast();
            let done = RcBlock::new(move || {
                let _ = tx.send(Ok(()));
            });
            // SAFETY: 主线程调用；data_types 是 WebKit 定义的数据类型常量集合，回调块由 WebKit 持有
            // 到完成为止。调用方超时返回后回调再到，只会发送失败。
            unsafe { store.removeDataOfTypes_modifiedSince_completionHandler(&set, &since, &done) };
        })
        .map_err(|e| format!("with_webview failed: {e}"))?;

    match rx.recv_timeout(timeout) {
        Ok(Ok(())) => Ok(()),
        Ok(Err(msg)) => Err(format!(
            "WKWebsiteDataStore removeDataOfTypes failed: {msg}"
        )),
        Err(mpsc::RecvTimeoutError::Timeout) => Err("clear browsing data timed out".to_string()),
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err("WKWebView data store unavailable".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(cache: bool, cookies: bool) -> BrowserDataClearKinds {
        BrowserDataClearKinds { cache, cookies }
    }

    #[test]
    fn types_cover_only_selected_kinds() {
        assert!(selected_types(kinds(false, false)).is_empty());
        assert_eq!(
            selected_types(kinds(true, false)),
            vec![
                DataType::DiskCache,
                DataType::MemoryCache,
                DataType::FetchCache
            ]
        );
        assert_eq!(selected_types(kinds(false, true)), vec![DataType::Cookies]);
        assert_eq!(selected_types(kinds(true, true)).len(), 4);
    }
}
