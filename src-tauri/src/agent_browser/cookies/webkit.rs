//! macOS：在内嵌浏览器（WKWebView）的 `WKHTTPCookieStore` 上读写 Cookie（mac 分支 §74）。
//!
//! Windows 侧见 [`super::webview`]（WebView2 `CookieManager` / DevTools）。macOS 上身份的
//! `data_directory` 在 WKWebView 上不生效：默认身份用 `WKWebsiteDataStore.defaultDataStore`，
//! 自建身份在 macOS 14+ 绑各自的 `dataStoreForIdentifier:`（§81，见
//! `commands::browser_identity::store_macos`），所以：
//! - 来源是 [`CookieSource::Tab`]：取该标签 `WKWebView.configuration.websiteDataStore` 的 Cookie 仓库；
//! - 来源是 [`CookieSource::Profile`]：按 Profile 目录认出身份，取该身份的 data store
//!   （与同身份标签是同一份；认不出时用默认 store）。
//!
//! 读：`getAllCookies` 取整个仓库，调用方再按站点过滤。写：逐条 `setCookie`，全部回调后汇总；
//! 构造失败与分区 Cookie（CHIPS，WebKit 这个接口写不了）只计数。
//!
//! WebKit 的 Cookie 接口只能在主线程调用：经 `with_webview` / `run_on_main_thread` 发起，结果由完成
//! 回调经通道送回，调用线程（阻塞线程）超时等待，不在主线程嵌套泵 run loop。Cookie 只在本进程
//! 内存中流转，不写日志。

use super::source::CookieSource;
use super::CookieRecord;
use crate::agent_browser::AgentBrowserError;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_foundation::{
    NSArray, NSDate, NSDictionary, NSHTTPCookie, NSHTTPCookieDomain, NSHTTPCookieExpires,
    NSHTTPCookieName, NSHTTPCookiePath, NSHTTPCookieSameSiteLax, NSHTTPCookieSameSitePolicy,
    NSHTTPCookieSameSiteStrict, NSHTTPCookieSecure, NSHTTPCookieValue, NSString,
};
use objc2_web_kit::{WKHTTPCookieStore, WKWebView};
use std::cell::Cell;
use std::ptr::NonNull;
use std::rc::Rc;
use std::sync::mpsc;
use std::time::Duration;

const COOKIE_TIMEOUT: Duration = Duration::from_secs(15);
/// `NSHTTPCookie` 没有公开 HttpOnly 常量，属性键就是这个字面量（值为 `TRUE`）。
const HTTP_ONLY_KEY: &str = "HttpOnly";
const FLAG_TRUE: &str = "TRUE";
const SAME_SITE_LAX: &str = "Lax";
const SAME_SITE_STRICT: &str = "Strict";
const SAME_SITE_NONE: &str = "None";
const ROOT_PATH: &str = "/";

type Reply<T> = mpsc::Sender<Result<T, String>>;

/// 写入结果：成功条数与失败（含跳过）条数。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct WriteOutcome {
    pub written: usize,
    pub failed: usize,
}

/// 读取来源仓库里的全部 Cookie。
pub fn read_all(source: &CookieSource) -> Result<Vec<CookieRecord>, AgentBrowserError> {
    let (tx, rx) = mpsc::channel();
    on_store(source, move |store| unsafe { start_get_all(store, tx) })?;
    wait(rx)
}

/// 把 Cookie 写进来源仓库。
pub fn write(
    source: &CookieSource,
    records: Vec<CookieRecord>,
) -> Result<WriteOutcome, AgentBrowserError> {
    let (tx, rx) = mpsc::channel();
    on_store(source, move |store| unsafe {
        start_write(store, &records, tx)
    })?;
    wait(rx)
}

/// 在主线程拿到来源对应的 `WKHTTPCookieStore` 并执行 `f`。拿不到时 `f` 被丢弃，
/// 通道随之断开，[`wait`] 立即报错。
fn on_store(
    source: &CookieSource,
    f: impl FnOnce(&WKHTTPCookieStore) + Send + 'static,
) -> Result<(), AgentBrowserError> {
    use tauri::Manager;
    let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
    match source {
        CookieSource::Tab { label, .. } => {
            let webview = app.get_webview(label).ok_or_else(|| {
                AgentBrowserError::WebviewNotReady("browser tab webview is gone".into())
            })?;
            webview
                .with_webview(move |platform| {
                    // SAFETY：闭包由 tauri 在主线程执行，`platform.inner()` 是这个标签存活的 WKWebView*。
                    let raw = platform.inner().cast::<WKWebView>();
                    if let Some(webview) = unsafe { raw.as_ref() } {
                        let store =
                            unsafe { webview.configuration().websiteDataStore().httpCookieStore() };
                        f(&store);
                    }
                })
                .map_err(|e| AgentBrowserError::Internal(format!("with_webview failed: {e}")))
        }
        CookieSource::Profile { data_dir } => {
            let data_dir = data_dir.clone();
            app.run_on_main_thread(move || {
                let Some(mtm) = MainThreadMarker::new() else {
                    return;
                };
                // 主线程上取该身份的 data store；同身份标签用的就是它（见模块文档）。
                let data_store =
                    crate::commands::browser_identity::store_macos::data_store_for_profile(
                        &data_dir, mtm,
                    );
                // SAFETY：主线程上取 data store 的 Cookie 仓库。
                let store = unsafe { data_store.httpCookieStore() };
                f(&store);
            })
            .map_err(|e| AgentBrowserError::Internal(format!("run_on_main_thread failed: {e}")))
        }
        CookieSource::Unavailable { code, .. } => {
            Err(AgentBrowserError::WebviewNotReady((*code).to_string()))
        }
    }
}

fn wait<T>(rx: mpsc::Receiver<Result<T, String>>) -> Result<T, AgentBrowserError> {
    match rx.recv_timeout(COOKIE_TIMEOUT) {
        Ok(Ok(v)) => Ok(v),
        Ok(Err(msg)) => Err(AgentBrowserError::Internal(format!(
            "WKHTTPCookieStore operation failed: {msg}"
        ))),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            Err(AgentBrowserError::Timeout(COOKIE_TIMEOUT.as_secs()))
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(AgentBrowserError::WebviewNotReady(
            "WKWebView cookie store unavailable".into(),
        )),
    }
}

/// # Safety
/// 仅可在主线程调用。
unsafe fn start_get_all(store: &WKHTTPCookieStore, tx: Reply<Vec<CookieRecord>>) {
    let handler = RcBlock::new(move |cookies: NonNull<NSArray<NSHTTPCookie>>| {
        // SAFETY：WebKit 保证回调参数是有效的 NSArray，只在回调期间借用。
        let cookies = unsafe { cookies.as_ref() };
        let records = (0..cookies.count())
            .map(|i| to_record(&cookies.objectAtIndex(i)))
            .collect();
        let _ = tx.send(Ok(records));
    });
    store.getAllCookies(&handler);
}

/// 逐条写入，单条构造失败 / 分区 Cookie 只计数；全部完成回调后送回汇总。
///
/// # Safety
/// 仅可在主线程调用。
unsafe fn start_write(
    store: &WKHTTPCookieStore,
    records: &[CookieRecord],
    tx: Reply<WriteOutcome>,
) {
    let mut failed = 0usize;
    let mut cookies: Vec<Retained<NSHTTPCookie>> = Vec::new();
    for record in records {
        if record.partition_key.is_some() {
            failed += 1;
            continue;
        }
        match to_ns_cookie(record) {
            Some(cookie) => cookies.push(cookie),
            None => failed += 1,
        }
    }
    let written = cookies.len();
    if written == 0 {
        let _ = tx.send(Ok(WriteOutcome { written, failed }));
        return;
    }
    let remaining = Rc::new(Cell::new(written));
    for cookie in cookies {
        let remaining = remaining.clone();
        let tx = tx.clone();
        let done = RcBlock::new(move || {
            let left = remaining.get().saturating_sub(1);
            remaining.set(left);
            if left == 0 {
                let _ = tx.send(Ok(WriteOutcome { written, failed }));
            }
        });
        store.setCookie_completionHandler(&cookie, Some(&done));
    }
}

/// `NSHTTPCookie` → [`CookieRecord`]。
///
/// WebKit 不区分 `SameSite=None` 与未声明（两者 `sameSitePolicy` 都是 nil）。Chrome 对未声明的按 Lax
/// 处理，会让跨站登录 Cookie 失效，所以 secure 且无策略的记为 `None`；非 secure 的记为未知。
fn to_record(cookie: &NSHTTPCookie) -> CookieRecord {
    let secure = cookie.isSecure();
    let policy = cookie.sameSitePolicy().map(|p| p.to_string());
    CookieRecord {
        name: cookie.name().to_string(),
        value: cookie.value().to_string(),
        domain: cookie.domain().to_string(),
        path: cookie.path().to_string(),
        expires: cookie.expiresDate().map(|d| d.timeIntervalSince1970()),
        http_only: cookie.isHTTPOnly(),
        secure,
        same_site: same_site_from_policy(policy.as_deref(), secure),
        partition_key: None,
    }
}

fn same_site_from_policy(policy: Option<&str>, secure: bool) -> Option<String> {
    match policy.map(str::to_ascii_lowercase).as_deref() {
        Some("lax") => Some(SAME_SITE_LAX.to_string()),
        Some("strict") => Some(SAME_SITE_STRICT.to_string()),
        _ if secure => Some(SAME_SITE_NONE.to_string()),
        _ => None,
    }
}

/// [`CookieRecord`] → `NSHTTPCookie`；必填项不合法时返回 `None`。
///
/// host-only 与域 Cookie 的约定与 CDP 一致：`domain` 以 `.` 开头是域 Cookie，否则只发给该主机。
fn to_ns_cookie(record: &CookieRecord) -> Option<Retained<NSHTTPCookie>> {
    if record.name.is_empty() || record.domain.trim_start_matches('.').is_empty() {
        return None;
    }
    let path = if record.path.starts_with('/') {
        record.path.as_str()
    } else {
        ROOT_PATH
    };
    let name = NSString::from_str(&record.name);
    let value = NSString::from_str(&record.value);
    let domain = NSString::from_str(&record.domain);
    let path = NSString::from_str(path);
    let flag = NSString::from_str(FLAG_TRUE);
    let http_only_key = NSString::from_str(HTTP_ONLY_KEY);
    let expires = record
        .expires
        .filter(|e| *e > 0.0)
        .map(NSDate::dateWithTimeIntervalSince1970);

    // SAFETY：读取 Foundation 导出的只读常量。
    let (k_name, k_value, k_domain, k_path, k_secure, k_expires, k_same_site, lax, strict) = unsafe {
        (
            NSHTTPCookieName,
            NSHTTPCookieValue,
            NSHTTPCookieDomain,
            NSHTTPCookiePath,
            NSHTTPCookieSecure,
            NSHTTPCookieExpires,
            NSHTTPCookieSameSitePolicy,
            NSHTTPCookieSameSiteLax,
            NSHTTPCookieSameSiteStrict,
        )
    };
    let mut keys: Vec<&NSString> = vec![k_name, k_value, k_domain, k_path];
    let mut values: Vec<&AnyObject> = vec![&name, &value, &domain, &path];
    if record.secure {
        keys.push(k_secure);
        values.push(&flag);
    }
    if record.http_only {
        keys.push(&http_only_key);
        values.push(&flag);
    }
    if let Some(expires) = expires.as_deref() {
        keys.push(k_expires);
        values.push(expires);
    }
    match record.same_site.as_deref() {
        Some(SAME_SITE_LAX) => {
            keys.push(k_same_site);
            values.push(lax);
        }
        Some(SAME_SITE_STRICT) => {
            keys.push(k_same_site);
            values.push(strict);
        }
        _ => {}
    }
    let properties = NSDictionary::<NSString, AnyObject>::from_slices(&keys, &values);
    // SAFETY：键都是 NSHTTPCookiePropertyKey（NSString），值是 NSString / NSDate。
    unsafe { NSHTTPCookie::cookieWithProperties(&properties) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 30 天后（Unix 秒，取整）。CFNetwork 会把过期时间压到「现在 + 400 天」以内（与 Chrome 同规则），
    /// 所以往返测试不能用固定的远期时间。
    fn in_30_days() -> f64 {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock after epoch")
            .as_secs();
        (now + 30 * 24 * 3600) as f64
    }

    fn sample() -> CookieRecord {
        CookieRecord {
            name: "sid".into(),
            value: "abc".into(),
            domain: ".example.com".into(),
            path: "/".into(),
            expires: Some(in_30_days()),
            http_only: true,
            secure: true,
            same_site: Some("Lax".into()),
            partition_key: None,
        }
    }

    #[test]
    fn same_site_mapping() {
        assert_eq!(
            same_site_from_policy(Some("lax"), false).as_deref(),
            Some("Lax")
        );
        assert_eq!(
            same_site_from_policy(Some("strict"), true).as_deref(),
            Some("Strict")
        );
        assert_eq!(same_site_from_policy(None, true).as_deref(), Some("None"));
        assert_eq!(same_site_from_policy(None, false), None);
    }

    #[test]
    fn ns_cookie_round_trip_keeps_attributes() {
        let record = sample();
        let expires = record.expires;
        let cookie = to_ns_cookie(&record).expect("valid cookie");
        let back = to_record(&cookie);
        assert_eq!(back.name, "sid");
        assert_eq!(back.value, "abc");
        assert_eq!(back.domain, ".example.com");
        assert_eq!(back.path, "/");
        assert!(back.secure);
        assert!(back.http_only);
        assert_eq!(back.same_site.as_deref(), Some("Lax"));
        assert_eq!(back.expires.map(|e| e.round()), expires);
    }

    #[test]
    fn host_only_and_session_cookie() {
        let record = CookieRecord {
            domain: "www.example.com".into(),
            expires: None,
            http_only: false,
            secure: false,
            same_site: None,
            ..sample()
        };
        let back = to_record(&to_ns_cookie(&record).expect("valid cookie"));
        assert_eq!(back.domain, "www.example.com");
        assert_eq!(back.expires, None);
        assert!(!back.secure && !back.http_only);
        assert_eq!(back.same_site, None);
    }

    #[test]
    fn rejects_empty_name_or_domain() {
        assert!(to_ns_cookie(&CookieRecord {
            name: String::new(),
            ..sample()
        })
        .is_none());
        assert!(to_ns_cookie(&CookieRecord {
            domain: ".".into(),
            ..sample()
        })
        .is_none());
    }
}
