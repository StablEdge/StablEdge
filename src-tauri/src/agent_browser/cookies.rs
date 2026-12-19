//! 用户内嵌浏览器（WebView2）与 agent 浏览器（Edge/CDP）之间的 Cookie 同步。
//!
//! - 来源：当前可见 → 最近一次使用的内嵌浏览器标签，标签已销毁时用它所属身份的 Profile，
//!   最后才用默认身份 `browser_identities/default`；主窗口 WebView 的 Profile 与标签互不共享，
//!   不再读它（规则见 [`source`]）；
//! - 读写：[`webview`]（`Network.getAllCookies` 优先，`CookieManager` 兜底 / 回写）；
//! - 与 CDP 结构的映射、按站点过滤：[`cdp`]（纯函数，可单测）；
//! - 写进工具结果的提示：[`notes`]（只含条数与域名，不含值）。
//!
//! 只同步 Cookie，不碰 localStorage / IndexedDB（设计文档已登记的取舍）。Cookie 只在宿主
//! 内存中流转：不落盘、不经 sidecar、不进模型上下文、不写日志。
//!
//! 纯终端宿主（不带 `gui`）没有内嵌浏览器：来源恒为「不可用」（
//! `LOGIN_SOURCE_WEBVIEW_UNAVAILABLE`），读写走下面的非 WebView 分支；agent 的后台 Edge
//! 用自己那一份登录态。

pub mod cdp;
#[cfg(feature = "gui")]
mod host_probe;
pub mod notes;
pub mod snapshot;
pub mod source;
#[cfg(all(windows, feature = "gui"))]
mod webview;
#[cfg(all(windows, feature = "gui"))]
mod webview_codec;
// macOS：内嵌 WKWebView 的 WKHTTPCookieStore（mac 分支 §74）。
#[cfg(all(target_os = "macos", feature = "gui"))]
mod webkit;

use super::AgentBrowserError;
use serde::{Deserialize, Serialize};
pub use source::CookieSource;

/// 后端无关的 Cookie 记录。`expires` 为 Unix 秒；`None` 表示会话 Cookie。
///
/// 故意不实现 `Display`，`Debug` 也不在日志里使用：值只允许进 CDP / WebView2 调用。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CookieRecord {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub expires: Option<f64>,
    pub http_only: bool,
    pub secure: bool,
    /// `Strict` / `Lax` / `None`；未知为 `None`。
    pub same_site: Option<String>,
    /// CHIPS 分区 Cookie 的 `partitionKey`（CDP 原样：新版是对象，旧版是字符串）。
    #[serde(default)]
    pub partition_key: Option<serde_json::Value>,
}

/// Cookie 的 domain 是否覆盖某主机（`.example.com` / `example.com` 都匹配
/// `www.example.com` 与 `example.com`）。
pub fn cookie_covers_host(cookie_domain: &str, host: &str) -> bool {
    let d = cookie_domain.trim_start_matches('.').to_ascii_lowercase();
    let h = host.to_ascii_lowercase();
    if d.is_empty() || h.is_empty() {
        return false;
    }
    h == d || h.ends_with(&format!(".{d}"))
}

/// 只保留覆盖任一 `hosts` 的 Cookie。
pub fn filter_for_hosts(records: Vec<CookieRecord>, hosts: &[String]) -> Vec<CookieRecord> {
    records
        .into_iter()
        .filter(|c| hosts.iter().any(|h| cookie_covers_host(&c.domain, h)))
        .collect()
}

/// 从 URL 提取主机名（无主机的 `about:` / `data:` 返回 `None`）。
pub fn host_of(url: &str) -> Option<String> {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

/// `GetCookies` 兜底时要查的 URL：目标页面本身与站点根。
fn fallback_urls(url: &str, host: &str) -> Vec<String> {
    let site = super::edge::antibot::registrable_domain(host);
    let root = format!("https://{site}/");
    let mut urls = vec![url.to_string()];
    if root != url {
        urls.push(root);
    }
    urls
}

/// 从 `source` 读取目标 `url` 所在站点的 Cookie（已按站点过滤）。须在阻塞线程调用。
pub fn read_site_cookies(
    source: &CookieSource,
    url: &str,
) -> Result<Vec<CookieRecord>, AgentBrowserError> {
    let Some(host) = host_of(url) else {
        return Ok(Vec::new());
    };
    #[cfg(all(windows, feature = "gui"))]
    {
        let all = webview::read_all(source, &fallback_urls(url, &host))?;
        Ok(cdp::filter_for_site(all, &host))
    }
    #[cfg(all(target_os = "macos", feature = "gui"))]
    {
        let _ = fallback_urls(url, &host);
        Ok(cdp::filter_for_site(webkit::read_all(source)?, &host))
    }
    #[cfg(not(any(
        all(windows, feature = "gui"),
        all(target_os = "macos", feature = "gui")
    )))]
    {
        let _ = (source, fallback_urls(url, &host));
        Ok(Vec::new())
    }
}

/// 回写前重读用户侧：`source` 里覆盖任一 `hosts` 的 Cookie（读整个 Profile 后过滤；
/// DevTools 不可用时退回按各主机页面与站点根 `GetCookies`）。须在阻塞线程调用。
pub fn read_cookies_covering(
    source: &CookieSource,
    hosts: &[String],
) -> Result<Vec<CookieRecord>, AgentBrowserError> {
    let mut urls: Vec<String> = Vec::new();
    for host in hosts {
        for url in fallback_urls(&format!("https://{host}/"), host) {
            if !urls.contains(&url) {
                urls.push(url);
            }
        }
    }
    #[cfg(all(windows, feature = "gui"))]
    {
        Ok(filter_for_hosts(webview::read_all(source, &urls)?, hosts))
    }
    #[cfg(all(target_os = "macos", feature = "gui"))]
    {
        let _ = urls;
        Ok(filter_for_hosts(webkit::read_all(source)?, hosts))
    }
    #[cfg(not(any(
        all(windows, feature = "gui"),
        all(target_os = "macos", feature = "gui")
    )))]
    {
        let _ = (source, urls);
        Ok(Vec::new())
    }
}

/// 把 Cookie 写回 `source` 的 Profile，返回 `(成功, 失败)` 条数。须在阻塞线程调用。
pub fn write_cookies(
    source: &CookieSource,
    records: Vec<CookieRecord>,
) -> Result<(usize, usize), AgentBrowserError> {
    if records.is_empty() {
        return Ok((0, 0));
    }
    #[cfg(all(windows, feature = "gui"))]
    {
        webview::write(source, records).map(|o| (o.written, o.failed))
    }
    #[cfg(all(target_os = "macos", feature = "gui"))]
    {
        webkit::write(source, records).map(|o| (o.written, o.failed))
    }
    #[cfg(not(any(
        all(windows, feature = "gui"),
        all(target_os = "macos", feature = "gui")
    )))]
    {
        let _ = source;
        Ok((0, 0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(domain: &str) -> CookieRecord {
        CookieRecord {
            name: "sid".into(),
            value: "abc".into(),
            domain: domain.into(),
            path: "".into(),
            expires: Some(1_900_000_000.0),
            http_only: true,
            secure: true,
            same_site: Some("Lax".into()),
            partition_key: None,
        }
    }

    #[test]
    fn cookie_domain_matching() {
        assert!(cookie_covers_host(".example.com", "www.example.com"));
        assert!(cookie_covers_host("example.com", "example.com"));
        assert!(cookie_covers_host(".Example.com", "API.example.com"));
        assert!(!cookie_covers_host("example.com", "notexample.com"));
        assert!(!cookie_covers_host("www.example.com", "example.com"));
        assert!(!cookie_covers_host("", "example.com"));
    }

    #[test]
    fn filters_by_touched_hosts() {
        let records = vec![sample(".example.com"), sample("other.org")];
        let kept = filter_for_hosts(records, &["shop.example.com".to_string()]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].domain, ".example.com");
    }

    #[test]
    fn extracts_host() {
        assert_eq!(
            host_of("https://A.Example.com/x").as_deref(),
            Some("a.example.com")
        );
        assert_eq!(host_of("about:blank"), None);
    }

    #[test]
    fn fallback_queries_page_and_site_root() {
        assert_eq!(
            fallback_urls("https://www.example.com/a", "www.example.com"),
            vec!["https://www.example.com/a", "https://example.com/"]
        );
        assert_eq!(
            fallback_urls("https://example.com/", "example.com"),
            vec!["https://example.com/"]
        );
    }

    #[test]
    fn record_without_partition_key_still_deserializes() {
        let json = r#"{"name":"a","value":"v","domain":"x.com","path":"/","expires":null,
            "http_only":false,"secure":true,"same_site":null}"#;
        let record: CookieRecord = serde_json::from_str(json).unwrap();
        assert_eq!(record.partition_key, None);
    }
}
