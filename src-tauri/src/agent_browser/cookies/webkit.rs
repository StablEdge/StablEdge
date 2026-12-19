//! Linux：在来源内嵌标签（WebKitGTK，见 [`super::source`]）上读写 Cookie，是 Windows 上
//! `webview.rs` 的对应实现。
//!
//! - 来源只支持还开着的内嵌标签（[`CookieSource::Tab`]，隐藏着的也算）；身份 Profile 目录
//!   （[`CookieSource::Profile`]）读写不了，返回 [`AgentBrowserError::Unsupported`]。
//! - 读：`webkit_cookie_manager_get_cookies` 对目标网址和站点根各取一次「会发给这个网址的 Cookie」。WebKitGTK
//!   2.40 没有一次取整个资料目录全部 Cookie 的接口，和 Windows 上 `GetCookies` 那条退路一样，兄弟子域的带不上。
//! - 写：`webkit_cookie_manager_add_cookie` 逐条写，单条失败只计数；分区 Cookie 写不了，跳过计数。
//!
//! 所有调用都经 `with_webview` 在 GTK 主线程上发起、在主线程上回调；回调里就地把 `soup::Cookie`
//! （不是 `Send`）转成 [`CookieRecord`] 再经通道送回，调用线程限时等，所以**不能在主线程上调**。
//! Cookie 只在本进程内存里流转，值不进日志和报错。

use super::source::CookieSource;
use super::CookieRecord;
use crate::agent_browser::AgentBrowserError;
use gtk::glib;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};
use webkit2gtk::{CookieManagerExt, WebViewExt, WebsiteDataManagerExt};

/// 等回调的上限，和 Windows 上 `webview.rs` 的 `COOKIE_TIMEOUT` 同值。
const COOKIE_TIMEOUT: Duration = Duration::from_secs(15);
/// 报错里写的接口名。
const COOKIE_API: &str = "WebKitGTK cookie operation";
/// `get_cookies` 只接受 http / https 网址。
const WEB_URL_PREFIXES: [&str; 2] = ["http://", "https://"];
/// `soup_cookie_new` 的 `max_age` 传 -1 是会话 Cookie。
const SESSION_MAX_AGE: i32 = -1;
const ROOT_PATH: &str = "/";
const SAME_SITE_STRICT: &str = "Strict";
const SAME_SITE_LAX: &str = "Lax";
const SAME_SITE_NONE: &str = "None";
const WEBVIEW_GONE: &str = "browser tab webview is gone";
const TAB_REQUIRED: &str =
    "Linux can only read or write sign-in cookies through a web tab open in the app";
const NO_COOKIE_MANAGER: &str = "the web view has no cookie manager";
const DROPPED: &str = "dropped before it reported a result";

/// 回调送回来的结果：失败是一句原因（glib 的错误文字，不含 Cookie 值）。
type Outcome<T> = Result<T, String>;

/// 写入结果：成功条数与失败（含跳过、没等到）条数。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct WriteOutcome {
    pub written: usize,
    pub failed: usize,
}

/// 写入时主线程送回的消息。
enum WriteReport {
    /// 视图上拿不到 Cookie 管理器，一条都写不了。
    NoManager,
    /// 一条写完：是否成功。
    Added(bool),
}

/// 读出会发给 `urls`（只取 http / https 的）的 Cookie，按名字、域、路径去重，留先读到的。
pub(super) fn read_for_urls(
    source: &CookieSource,
    urls: &[String],
) -> Result<Vec<CookieRecord>, AgentBrowserError> {
    let webview = tab_webview(source)?;
    let mut out: Vec<CookieRecord> = Vec::new();
    for url in urls.iter().filter(|u| is_web_url(u)) {
        for record in read_one(&webview, url.clone())? {
            if !out.iter().any(|o| same_cookie(o, &record)) {
                out.push(record);
            }
        }
    }
    Ok(out)
}

/// 把 Cookie 逐条写进来源标签；分区 Cookie 不写、计入失败。
pub(super) fn write(
    source: &CookieSource,
    records: Vec<CookieRecord>,
) -> Result<WriteOutcome, AgentBrowserError> {
    let webview = tab_webview(source)?;
    let partitioned = records.iter().filter(|r| r.partition_key.is_some()).count();
    let writable: Vec<CookieRecord> = records
        .into_iter()
        .filter(|r| r.partition_key.is_none())
        .collect();
    let expected = writable.len();
    if expected == 0 {
        return Ok(WriteOutcome {
            written: 0,
            failed: partitioned,
        });
    }
    let (tx, rx) = mpsc::channel::<WriteReport>();
    webview
        .with_webview(move |platform| {
            let Some(manager) = cookie_manager(&platform.inner()) else {
                let _ = tx.send(WriteReport::NoManager);
                return;
            };
            for record in &writable {
                let Some(mut cookie) = soup_from_record(record) else {
                    let _ = tx.send(WriteReport::Added(false));
                    continue;
                };
                let item_tx = tx.clone();
                manager.add_cookie(&mut cookie, gio::Cancellable::NONE, move |result| {
                    let _ = item_tx.send(WriteReport::Added(result.is_ok()));
                });
            }
        })
        .map_err(with_webview_failed)?;
    let written = collect_writes(&rx, expected)?;
    Ok(WriteOutcome {
        written,
        failed: partitioned + expected - written,
    })
}

fn is_web_url(url: &str) -> bool {
    WEB_URL_PREFIXES.iter().any(|p| url.starts_with(p))
}

fn same_cookie(a: &CookieRecord, b: &CookieRecord) -> bool {
    a.name == b.name && a.domain == b.domain && a.path == b.path
}

/// 只认还开着的内嵌标签。
fn tab_webview(source: &CookieSource) -> Result<tauri::Webview, AgentBrowserError> {
    use tauri::Manager;
    match source {
        CookieSource::Tab { label, .. } => {
            let app = crate::host::gui::app_handle().map_err(AgentBrowserError::Internal)?;
            app.get_webview(label)
                .ok_or_else(|| AgentBrowserError::WebviewNotReady(WEBVIEW_GONE.into()))
        }
        CookieSource::Profile { .. } => Err(AgentBrowserError::Unsupported(TAB_REQUIRED.into())),
        CookieSource::Unavailable { code, .. } => {
            Err(AgentBrowserError::WebviewNotReady((*code).to_string()))
        }
    }
}

/// 主线程上调：视图所在数据目录的 Cookie 管理器。
fn cookie_manager(view: &webkit2gtk::WebView) -> Option<webkit2gtk::CookieManager> {
    view.website_data_manager()?.cookie_manager()
}

/// 读会发给 `url` 的 Cookie；回调里就地转成 [`CookieRecord`]。
fn read_one(webview: &tauri::Webview, url: String) -> Result<Vec<CookieRecord>, AgentBrowserError> {
    let (tx, rx) = mpsc::channel::<Outcome<Vec<CookieRecord>>>();
    webview
        .with_webview(move |platform| {
            let Some(manager) = cookie_manager(&platform.inner()) else {
                let _ = tx.send(Err(NO_COOKIE_MANAGER.to_string()));
                return;
            };
            manager.cookies(&url, gio::Cancellable::NONE, move |result| {
                let outcome: Outcome<Vec<CookieRecord>> = result
                    .map(|list| {
                        list.into_iter()
                            .filter_map(|mut c| record_from_soup(&mut c))
                            .collect()
                    })
                    .map_err(|e| e.to_string());
                let _ = tx.send(outcome);
            });
        })
        .map_err(with_webview_failed)?;
    match rx.recv_timeout(COOKIE_TIMEOUT) {
        Ok(Ok(records)) => Ok(records),
        Ok(Err(msg)) => Err(failed(&msg)),
        Err(RecvTimeoutError::Timeout) => Err(timed_out()),
        // 发起那一步没跑到，或者视图在回调前没了。
        Err(RecvTimeoutError::Disconnected) => Err(failed(DROPPED)),
    }
}

/// 收齐 `expected` 条写入结果，或总共等到 [`COOKIE_TIMEOUT`] 为止；返回成功条数（没等到的算失败）。
fn collect_writes(rx: &Receiver<WriteReport>, expected: usize) -> Result<usize, AgentBrowserError> {
    let deadline = Instant::now() + COOKIE_TIMEOUT;
    let (mut received, mut written) = (0, 0);
    while received < expected {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(remaining) {
            Ok(WriteReport::Added(ok)) => {
                received += 1;
                if ok {
                    written += 1;
                }
            }
            Ok(WriteReport::NoManager) => return Err(failed(NO_COOKIE_MANAGER)),
            Err(_) => break,
        }
    }
    Ok(written)
}

fn with_webview_failed(e: tauri::Error) -> AgentBrowserError {
    AgentBrowserError::Internal(format!("with_webview failed: {e}"))
}

fn failed(msg: &str) -> AgentBrowserError {
    AgentBrowserError::Internal(format!("{COOKIE_API} failed: {msg}"))
}

fn timed_out() -> AgentBrowserError {
    AgentBrowserError::Timeout(COOKIE_TIMEOUT.as_secs())
}

/// libsoup 的字符串字段：空的当没有。
fn non_empty(text: Option<glib::GString>) -> Option<String> {
    text.map(String::from).filter(|t| !t.is_empty())
}

/// libsoup 的 SameSite 策略换成 CDP 的写法。没写 SameSite 的 Cookie 在 libsoup 里分不出来，
/// `None` 只在 secure 时照传，不是 secure 的交给 Chrome 按默认处理。
fn same_site_name(policy: soup::SameSitePolicy, secure: bool) -> Option<String> {
    let name = match policy {
        soup::SameSitePolicy::Strict => SAME_SITE_STRICT,
        soup::SameSitePolicy::Lax => SAME_SITE_LAX,
        soup::SameSitePolicy::None if secure => SAME_SITE_NONE,
        _ => return None,
    };
    Some(name.to_string())
}

/// CDP 写法的 SameSite 换成 libsoup 的策略（不分大小写）；不认识的不设。
fn same_site_policy(name: &str) -> Option<soup::SameSitePolicy> {
    [
        (SAME_SITE_STRICT, soup::SameSitePolicy::Strict),
        (SAME_SITE_LAX, soup::SameSitePolicy::Lax),
        (SAME_SITE_NONE, soup::SameSitePolicy::None),
    ]
    .into_iter()
    .find(|(known, _)| known.eq_ignore_ascii_case(name))
    .map(|(_, policy)| policy)
}

/// `soup::Cookie` → [`CookieRecord`]；名字或域为空返回 `None`。域前带点是域 Cookie、不带点是
/// 只给这个主机的，和 CDP 一致，原样保留。
pub(super) fn record_from_soup(cookie: &mut soup::Cookie) -> Option<CookieRecord> {
    let name = non_empty(cookie.name())?;
    let domain = non_empty(cookie.domain())?;
    let secure = cookie.is_secure();
    Some(CookieRecord {
        name,
        value: cookie.value().map(String::from).unwrap_or_default(),
        domain,
        path: cookie
            .path()
            .map(String::from)
            .unwrap_or_else(|| ROOT_PATH.to_string()),
        expires: cookie.expires().map(|at| at.to_unix() as f64),
        http_only: cookie.is_http_only(),
        secure,
        same_site: same_site_name(cookie.same_site_policy(), secure),
        partition_key: None,
    })
}

/// [`CookieRecord`] → `soup::Cookie`；分区 Cookie 返回 `None`。过期时间超出 GLib 能表示的范围时
/// 当会话 Cookie 写。
pub(super) fn soup_from_record(record: &CookieRecord) -> Option<soup::Cookie> {
    if record.partition_key.is_some() {
        return None;
    }
    let mut cookie = soup::Cookie::new(
        &record.name,
        &record.value,
        &record.domain,
        &record.path,
        SESSION_MAX_AGE,
    );
    if let Some(at) = record
        .expires
        .and_then(|e| glib::DateTime::from_unix_utc(e as i64).ok())
    {
        cookie.set_expires(&at);
    }
    cookie.set_secure(record.secure);
    cookie.set_http_only(record.http_only);
    if let Some(policy) = record.same_site.as_deref().and_then(same_site_policy) {
        cookie.set_same_site_policy(policy);
    }
    Some(cookie)
}

#[cfg(test)]
#[path = "webkit_tests.rs"]
mod tests;
