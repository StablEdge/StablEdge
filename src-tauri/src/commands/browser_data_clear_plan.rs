//! 「清除缓存和 Cookie」在 Linux 上的两份清法里不分平台的部分：内嵌网页标签清哪几类、两份结果
//! 怎么并成命令的一个返回。真正调 WebKitGTK 的在 `browser_data_clear_linux.rs`。
//!
//! 清的范围照 Windows 上那一份（`browser_data_clear.rs` 的 `browsing_data_mask`）：缓存是 HTTP 磁盘
//! 缓存加网页脚本存的 Cache Storage，Cookie 就是 Cookie。Windows 上不清本地存储（localStorage、
//! IndexedDB 等），这里也不清；WebKit 自己在内存里留的那份资源缓存是缓存的一部分，跟着一起清。

use super::BrowserDataClearKinds;

/// 内嵌网页标签那份要清的一类数据。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum EmbeddedDataClass {
    /// HTTP 磁盘缓存（对应 WebView2 的 `DISK_CACHE`）。
    DiskCache,
    /// 网页进程内存里的资源缓存（WebView2 没有单列，属于「缓存」）。
    MemoryCache,
    /// 网页脚本经 Cache API 存的缓存（对应 WebView2 的 `CACHE_STORAGE`）。
    CacheStorage,
    /// Cookie，也就是各网站的登录状态。
    Cookies,
}

/// 勾了「缓存」清的几类。
const CACHE_CLASSES: &[EmbeddedDataClass] = &[
    EmbeddedDataClass::DiskCache,
    EmbeddedDataClass::MemoryCache,
    EmbeddedDataClass::CacheStorage,
];
/// 勾了「Cookie」清的几类。
const COOKIE_CLASSES: &[EmbeddedDataClass] = &[EmbeddedDataClass::Cookies];

/// 内嵌网页标签那一份清失败时，报给前端的说明里那一份的名字。
const EMBEDDED_PART: &str = "embedded browser tabs";
/// 专用 Chrome 那一份的名字。
const SHARED_CHROME_PART: &str = "shared Chrome";

/// 按前端勾选项列出内嵌网页标签那份要清的几类；一项都没勾就是空的。
pub(super) fn embedded_classes(kinds: BrowserDataClearKinds) -> Vec<EmbeddedDataClass> {
    let mut classes = Vec::new();
    if kinds.cache {
        classes.extend_from_slice(CACHE_CLASSES);
    }
    if kinds.cookies {
        classes.extend_from_slice(COOKIE_CLASSES);
    }
    classes
}

/// 两份各清各的，都做完以后并成一个结果：都成了才算成；有一份没成就报失败，说明里写清是哪一份
/// 没成、另一份成没成，不说成全部清掉了。
pub(super) fn merge_outcomes(
    embedded: Result<(), String>,
    shared_chrome: Result<(), String>,
) -> Result<(), String> {
    match (embedded, shared_chrome) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(embedded), Ok(())) => Err(format!(
            "{EMBEDDED_PART} failed: {embedded}; {SHARED_CHROME_PART} succeeded"
        )),
        (Ok(()), Err(chrome)) => Err(format!(
            "{SHARED_CHROME_PART} failed: {chrome}; {EMBEDDED_PART} succeeded"
        )),
        (Err(embedded), Err(chrome)) => Err(format!(
            "{EMBEDDED_PART} failed: {embedded}; {SHARED_CHROME_PART} failed: {chrome}"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(cache: bool, cookies: bool) -> BrowserDataClearKinds {
        BrowserDataClearKinds { cache, cookies }
    }

    #[test]
    fn nothing_selected_clears_nothing() {
        assert!(embedded_classes(kinds(false, false)).is_empty());
    }

    #[test]
    fn cache_covers_disk_memory_and_cache_storage_only() {
        assert_eq!(
            embedded_classes(kinds(true, false)),
            vec![
                EmbeddedDataClass::DiskCache,
                EmbeddedDataClass::MemoryCache,
                EmbeddedDataClass::CacheStorage,
            ]
        );
    }

    #[test]
    fn cookies_cover_cookies_only() {
        assert_eq!(
            embedded_classes(kinds(false, true)),
            vec![EmbeddedDataClass::Cookies]
        );
    }

    #[test]
    fn both_selected_cover_both_sets() {
        let classes = embedded_classes(kinds(true, true));
        assert_eq!(classes.len(), CACHE_CLASSES.len() + COOKIE_CLASSES.len());
        assert!(CACHE_CLASSES.iter().all(|class| classes.contains(class)));
        assert!(classes.contains(&EmbeddedDataClass::Cookies));
    }

    #[test]
    fn both_parts_succeeding_is_success() {
        assert_eq!(merge_outcomes(Ok(()), Ok(())), Ok(()));
    }

    #[test]
    fn one_part_failing_is_a_failure_that_names_it() {
        let embedded = merge_outcomes(Err("timed out".into()), Ok(())).unwrap_err();
        assert!(embedded.contains(&format!("{EMBEDDED_PART} failed: timed out")));
        assert!(embedded.contains(&format!("{SHARED_CHROME_PART} succeeded")));

        let chrome = merge_outcomes(Ok(()), Err("no page".into())).unwrap_err();
        assert!(chrome.contains(&format!("{SHARED_CHROME_PART} failed: no page")));
        assert!(chrome.contains(&format!("{EMBEDDED_PART} succeeded")));
    }

    #[test]
    fn both_parts_failing_reports_both() {
        let message = merge_outcomes(Err("a".into()), Err("b".into())).unwrap_err();
        assert!(message.contains(&format!("{EMBEDDED_PART} failed: a")));
        assert!(message.contains(&format!("{SHARED_CHROME_PART} failed: b")));
    }
}
