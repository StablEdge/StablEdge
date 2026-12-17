//! `shared_chrome_clear.rs` 的用例。连接的另一头是一个按脚本应答的假浏览器，所以这里钉得住的是
//! 「发了哪几条命令、按什么顺序、应答不对时报不报失败」；这些命令在真的 Chrome 上到底清没清掉，
//! 这里测不到，在虚拟机实测里看。

use super::*;
use crate::agent_browser::edge::transport::{CdpTransport, TransportChannels};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

const COOKIES: SiteDataKinds = kinds(true, false);
const CACHE: SiteDataKinds = kinds(false, true);
const BOTH: SiteDataKinds = kinds(true, true);
const NOTHING: SiteDataKinds = kinds(false, false);
const SESSION: &str = "S";
const REFUSED: &str = "refused by the test";

/// 假浏览器对一条命令的应答：`Err` 回成一条协议错误。
type Answer = Result<Value, &'static str>;
/// 假浏览器收到的一条命令：方法名，和它发往的页面会话（发给浏览器本身的是 `None`）。
type Sent = (String, Option<String>);
type Seen = Arc<Mutex<Vec<Sent>>>;

const fn kinds(cookies: bool, cache: bool) -> SiteDataKinds {
    SiteDataKinds { cookies, cache }
}

struct Scripted(TransportChannels);

impl CdpTransport for Scripted {
    fn open(self) -> TransportChannels {
        self.0
    }
}

/// 一条连着假浏览器的连接。假浏览器每收到一条命令就记下来，再按 `answer` 应答。
fn connection(answer: fn(&str) -> Answer) -> (Arc<CdpClient>, Seen) {
    let (outgoing, mut requests) = mpsc::unbounded_channel::<String>();
    let (replies, incoming) = mpsc::unbounded_channel();
    let seen = Seen::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Some(text) = requests.recv().await {
            let request: Value = serde_json::from_str(&text).expect("a json request");
            let method = request["method"].as_str().expect("a method").to_string();
            let session = request["sessionId"].as_str().map(str::to_string);
            let reply = match answer(&method) {
                Ok(result) => json!({ "id": request["id"], "result": result }),
                Err(message) => json!({ "id": request["id"], "error": { "message": message } }),
            };
            log.lock().unwrap().push((method, session));
            if replies.send(reply.to_string()).is_err() {
                break;
            }
        }
    });
    let channels = TransportChannels { outgoing, incoming };
    (Arc::new(CdpClient::new(Scripted(channels))), seen)
}

/// 一切正常的 Chrome：清完以后一个 Cookie 都不剩，有一张页面可借。
fn healthy(method: &str) -> Answer {
    let targets = json!({ "targetInfos": [
        { "targetId": "W", "type": "service_worker", "url": "https://a.example/sw.js" },
        { "targetId": "P", "type": "page", "url": "https://a.example/" },
    ]});
    Ok(match method {
        "Storage.getCookies" => json!({ "cookies": [] }),
        "Target.getTargets" => targets,
        "Target.attachToTarget" => json!({ "sessionId": SESSION }),
        _ => json!({}),
    })
}

/// 说清完了、再问却还剩一个 Cookie 的 Chrome。
fn keeps_a_cookie(method: &str) -> Answer {
    match method {
        "Storage.getCookies" => Ok(json!({ "cookies": [{ "name": "sid" }] })),
        other => healthy(other),
    }
}

fn to_browser(method: &str) -> Sent {
    (method.to_string(), None)
}

fn to_page(method: &str) -> Sent {
    (method.to_string(), Some(SESSION.to_string()))
}

fn methods(seen: &Seen) -> Vec<String> {
    let seen = seen.lock().unwrap();
    seen.iter().map(|(method, _)| method.clone()).collect()
}

#[tokio::test]
async fn cookies_are_cleared_by_chrome_and_then_counted() {
    let (cdp, seen) = connection(healthy);
    clear_over(&cdp, COOKIES).await.expect("cleared");
    let expected = [
        to_browser("Storage.clearCookies"),
        to_browser("Storage.getCookies"),
    ];
    assert_eq!(*seen.lock().unwrap(), expected);
}

#[tokio::test]
async fn a_cookie_left_after_clearing_fails_the_command() {
    let (cdp, _seen) = connection(keeps_a_cookie);
    let error = clear_over(&cdp, COOKIES).await.expect_err("not empty");
    assert!(error.to_string().contains("1 cookies"), "{error}");
}

/// 问不出还剩几个，就不能说清掉了。
#[tokio::test]
async fn a_count_that_cannot_be_read_fails_the_command() {
    fn answers_without_a_list(method: &str) -> Answer {
        match method {
            "Storage.getCookies" => Ok(json!({})),
            other => healthy(other),
        }
    }
    let (cdp, _seen) = connection(answers_without_a_list);
    let error = clear_over(&cdp, COOKIES).await.expect_err("no count");
    assert!(error.to_string().contains(NO_COOKIE_LIST), "{error}");
}

/// Cookie 那一样 Chrome 不肯清：不再去数；缓存照清（两样互不相干）；命令报 Cookie 的失败。
#[tokio::test]
async fn a_refused_cookie_clear_still_clears_the_cache_and_fails() {
    fn refuses_to_clear(method: &str) -> Answer {
        match method {
            "Storage.clearCookies" => Err(REFUSED),
            other => healthy(other),
        }
    }
    let (cdp, seen) = connection(refuses_to_clear);
    let error = clear_over(&cdp, BOTH).await.expect_err("refused");
    assert!(error.to_string().contains(REFUSED), "{error}");
    let expected = [
        "Storage.clearCookies",
        "Target.getTargets",
        "Target.attachToTarget",
        "Network.clearBrowserCache",
        "Target.detachFromTarget",
    ];
    assert_eq!(methods(&seen), expected);
}

/// 自检说 Cookie 还有剩（也可能是页面刚又写了一个）：缓存照清，命令仍报失败。
#[tokio::test]
async fn a_cookie_left_does_not_keep_the_cache_from_being_cleared() {
    let (cdp, seen) = connection(keeps_a_cookie);
    let error = clear_over(&cdp, BOTH).await.expect_err("not empty");
    assert!(error.to_string().contains("1 cookies"), "{error}");
    let sent = methods(&seen);
    let cleared = sent.iter().any(|method| method == CLEAR_CACHE);
    assert!(cleared, "{sent:?}");
}

/// 两样都没清成：报的是先做的那一样（Cookie）。
#[tokio::test]
async fn when_both_fail_the_cookie_failure_is_the_one_reported() {
    fn keeps_a_cookie_and_has_no_page(method: &str) -> Answer {
        match method {
            "Target.getTargets" => Ok(json!({ "targetInfos": [] })),
            other => keeps_a_cookie(other),
        }
    }
    let (cdp, _seen) = connection(keeps_a_cookie_and_has_no_page);
    let error = clear_over(&cdp, BOTH).await.expect_err("both failed");
    assert!(error.to_string().contains("1 cookies"), "{error}");
}

#[tokio::test]
async fn the_cache_is_cleared_through_a_borrowed_page_and_the_page_is_let_go() {
    let (cdp, seen) = connection(healthy);
    clear_over(&cdp, CACHE).await.expect("cleared");
    let expected = [
        to_browser("Target.getTargets"),
        to_browser("Target.attachToTarget"),
        to_page("Network.clearBrowserCache"),
        to_browser("Target.detachFromTarget"),
    ];
    assert_eq!(*seen.lock().unwrap(), expected);
}

#[tokio::test]
async fn the_page_is_let_go_even_when_the_cache_clear_is_refused() {
    fn refuses_the_cache(method: &str) -> Answer {
        match method {
            "Network.clearBrowserCache" => Err(REFUSED),
            other => healthy(other),
        }
    }
    let (cdp, seen) = connection(refuses_the_cache);
    let error = clear_over(&cdp, CACHE).await.expect_err("refused");
    assert!(error.to_string().contains(REFUSED), "{error}");
    let last = methods(&seen).pop();
    assert_eq!(last.as_deref(), Some("Target.detachFromTarget"));
}

/// 没有页面可借就清不了缓存：报失败，不能当成清过了。
#[tokio::test]
async fn without_a_page_the_cache_is_not_reported_as_cleared() {
    fn has_no_page(method: &str) -> Answer {
        match method {
            "Target.getTargets" => Ok(json!({ "targetInfos": [] })),
            other => healthy(other),
        }
    }
    let (cdp, seen) = connection(has_no_page);
    let error = clear_over(&cdp, CACHE).await.expect_err("no page");
    assert!(error.to_string().contains(NO_PAGE), "{error}");
    assert_eq!(methods(&seen), ["Target.getTargets"]);
}

/// 两样都选：先 Cookie 后缓存。借的那张是页面，不是列在它前面的 service worker。
#[tokio::test]
async fn both_kinds_do_the_cookies_first() {
    let (cdp, seen) = connection(healthy);
    clear_over(&cdp, BOTH).await.expect("cleared");
    let expected = [
        "Storage.clearCookies",
        "Storage.getCookies",
        "Target.getTargets",
        "Target.attachToTarget",
        "Network.clearBrowserCache",
        "Target.detachFromTarget",
    ];
    assert_eq!(methods(&seen), expected);
}

#[test]
fn the_borrowed_page_is_a_page_and_not_a_worker() {
    let targets = json!({ "targetInfos": [
        { "targetId": "W", "type": "service_worker", "url": "https://a.example/sw.js" },
        { "targetId": "P", "type": "page", "url": "https://a.example/" },
    ]});
    assert_eq!(any_page(&targets), Some("P"));
    assert_eq!(any_page(&json!({ "targetInfos": [] })), None);
    assert_eq!(any_page(&json!({})), None);
}

/// 一样都没选，或者从没开过专用 Chrome（资料目录还不存在）：不找浏览器、不启动、不建目录。
/// 可执行文件和目录都是不存在的路径，真去启动的话这里会报错。
#[tokio::test]
async fn nothing_selected_or_no_profile_yet_starts_nothing() {
    let profile = PathBuf::from("never-created-shared-profile");
    let dir = profile.clone();
    let chrome = SharedChrome::new(
        PathBuf::from("never-started-browser"),
        Arc::new(move || dir.clone()),
    );
    chrome.clear_site_data(NOTHING).await.expect("none");
    chrome.clear_site_data(BOTH).await.expect("no profile");
    assert!(chrome.running.lock().await.is_none());
    assert!(!profile.exists());
}

/// 「开着」和「没开着」两条路要一个真进程来当浏览器进程，只在 Linux 上测。
#[cfg(target_os = "linux")]
#[path = "shared_chrome_clear_linux_tests.rs"]
mod open_or_closed;
