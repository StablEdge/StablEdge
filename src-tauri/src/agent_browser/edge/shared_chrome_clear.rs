//! 清专用 Chrome 里的 Cookie 和缓存：设置里「清除浏览数据」在 Linux 上走这里。
//!
//! 让 Chrome 自己清，不去删它资料目录里的文件。文件名是 Chrome 内部的事，哪个版本改了名，
//! 「把清单里的文件删掉」就会什么都没删却不报错，用户以为登录清掉了其实还在。
//!
//! - Cookie：浏览器级的 `Storage.clearCookies`。清完再用 `Storage.getCookies` 问一遍还剩几个，
//!   不是 0 就报失败。验的是「没有了」，不是「文件不在了」。
//! - 缓存：`Network.clearBrowserCache`。这条命令只有页面会话收，所以借一张现成的页面发，发完就
//!   分离。缓存没有办法反过来问一遍，只能信这条命令的应答。
//! - 专用 Chrome 开着：就在它身上清，窗口不关。已经打开的页面要刷新后才看得出变化，这里不替用户
//!   刷新。
//! - 没开着：在同一个资料目录里不带窗口起一次，清完请它自己关（它要把结果写回磁盘）。资料目录
//!   还不存在（从没开过专用 Chrome）就什么都不做，不为这个去启动它。
//!
//! - 两样各清各的：一样没清成不耽误另一样，都做完以后有失败就报第一个（Cookie 在前）。
//!
//! 整个过程拿着 [`SharedChrome`] 的那把锁：清的时候来的「打开标签」等它清完。
//!
//! 现在**没清**的：网页自己用脚本存的那份缓存（Cache Storage），它要一个站点一个站点地清；
//! Chrome 自己记的浏览历史。
//!
//! 下面几条是照协议文档写的，还没在真的 Chrome 上跑过，等虚拟机实测：
//! - 上面三条命令的实际效果，包括 `Network.clearBrowserCache` 清的是整个资料目录的缓存而不只是
//!   借来的那张页面的；
//! - 不带窗口起的那一次和带窗口时用的是同一份 Cookie 和缓存；
//! - 窗口开着、页面还在跑的时候，清完马上问，会不会因为页面立刻又写了新的 Cookie 而不是 0。

use super::super::backend::BackendResult;
use super::super::AgentBrowserError;
use super::cdp::CdpClient;
use super::process::EdgeMode;
use super::shared_chrome::{Running, SharedChrome};
use serde_json::{json, Value};
use std::future::Future;

const CLEAR_COOKIES: &str = "Storage.clearCookies";
const GET_COOKIES: &str = "Storage.getCookies";
const GET_TARGETS: &str = "Target.getTargets";
const ATTACH: &str = "Target.attachToTarget";
const DETACH: &str = "Target.detachFromTarget";
const CLEAR_CACHE: &str = "Network.clearBrowserCache";
const PAGE_TARGET: &str = "page";

const NO_COOKIE_LIST: &str =
    "Storage.getCookies returned no cookie list; cannot confirm the cookies are gone";
const NO_PAGE: &str = "the browser has no page to send Network.clearBrowserCache through";
const NO_SESSION: &str = "Target.attachToTarget returned no sessionId";

/// 要清哪几样。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SiteDataKinds {
    /// Cookie，也就是各网站的登录状态。
    pub cookies: bool,
    /// 网页资源的磁盘缓存。
    pub cache: bool,
}

impl SharedChrome {
    /// 清专用 Chrome 资料目录里的 Cookie 和缓存。一样都没选，或者这个目录还不存在，就什么都不做。
    pub async fn clear_site_data(&self, kinds: SiteDataKinds) -> BackendResult<()> {
        if !kinds.cookies && !kinds.cache {
            return Ok(());
        }
        let mut slot = self.running.lock().await;
        if slot.is_none() && !(self.profile_dir)().exists() {
            return Ok(());
        }
        clear_in(&mut slot, kinds, || self.start(EdgeMode::Headless)).await
    }
}

/// 开着就在它身上清；没开着就用 `start_hidden` 起一个不带窗口的，清完关掉。
async fn clear_in<F, Fut>(
    slot: &mut Option<Running>,
    kinds: SiteDataKinds,
    start_hidden: F,
) -> BackendResult<()>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = BackendResult<Running>>,
{
    if let Some(running) = slot.as_mut() {
        if running.usable() {
            return clear_over(&running.cdp, kinds).await;
        }
    }
    // 槽里那个已经用不了了（用户关了窗口）：先收掉它，资料目录才空得出来。
    if let Some(mut gone) = slot.take() {
        gone.process.kill().await;
    }
    let temporary = start_hidden().await?;
    let cleared = clear_over(&temporary.cdp, kinds).await;
    // 清没清成都要关：它占着资料目录，留着的话用户下次开窗口会报目录被占。
    temporary.close().await;
    cleared
}

/// 在一条连着 Chrome 的连接上清。勾了哪样做哪样，两样互不相干：Cookie 没清成（或者自检误报）
/// 不耽误清缓存。都做完以后有失败就报第一个。
async fn clear_over(cdp: &CdpClient, kinds: SiteDataKinds) -> BackendResult<()> {
    let cookies = if kinds.cookies {
        clear_cookies(cdp).await
    } else {
        Ok(())
    };
    let cache = if kinds.cache {
        clear_http_cache(cdp).await
    } else {
        Ok(())
    };
    if let (Err(_), Err(also)) = (&cookies, &cache) {
        // 报出去的只有 Cookie 那一个，缓存这个记在日志里，不让它没了下文。
        tracing::warn!(
            target: "stabledge::agent_browser",
            error = %also,
            "clearing the cache failed as well; the cookie failure is the one reported"
        );
    }
    cookies.and(cache)
}

/// 清掉全部 Cookie，再问一遍确认真的一个都不剩。
async fn clear_cookies(cdp: &CdpClient) -> BackendResult<()> {
    cdp.send(CLEAR_COOKIES, json!({}), None).await?;
    let left = cdp.send(GET_COOKIES, json!({}), None).await?;
    let count = left.get("cookies").and_then(Value::as_array).map(Vec::len);
    match count {
        Some(0) => Ok(()),
        Some(count) => Err(AgentBrowserError::Internal(format!(
            "{count} cookies are still there after {CLEAR_COOKIES}"
        ))),
        None => Err(internal(NO_COOKIE_LIST)),
    }
}

/// 清网页资源的磁盘缓存：借一张页面发命令，成不成都把它放开。
async fn clear_http_cache(cdp: &CdpClient) -> BackendResult<()> {
    let targets = cdp.send(GET_TARGETS, json!({}), None).await?;
    let page = any_page(&targets).ok_or_else(|| internal(NO_PAGE))?;
    let attach = json!({ "targetId": page, "flatten": true });
    let attached = cdp.send(ATTACH, attach, None).await?;
    let session = attached
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or_else(|| internal(NO_SESSION))?
        .to_string();
    let cleared = cdp.send(CLEAR_CACHE, json!({}), Some(&session)).await;
    let detach = json!({ "sessionId": session });
    if let Err(error) = cdp.send(DETACH, detach, None).await {
        // 放不开只是多留一个没人用的会话，窗口关掉时它跟着没；不算清除失败。
        tracing::warn!(
            target: "stabledge::agent_browser",
            %error,
            "could not detach from the page borrowed to clear the cache"
        );
    }
    cleared?;
    Ok(())
}

/// 从 `Target.getTargets` 的结果里随便找一张页面。
fn any_page(targets: &Value) -> Option<&str> {
    targets
        .get("targetInfos")?
        .as_array()?
        .iter()
        .find(|info| info["type"] == PAGE_TARGET)?
        .get("targetId")?
        .as_str()
}

fn internal(message: &str) -> AgentBrowserError {
    AgentBrowserError::Internal(message.to_string())
}

#[cfg(test)]
#[path = "shared_chrome_clear_tests.rs"]
mod tests;
