//! 内嵌浏览器标签的诊断日志（target `stabledge::browser_tab`）：导航、新窗口请求与标签创建。
//!
//! - URL 一律经 [`redact_for_log`]：只对 http(s) 保留主机、端口与路径（过长的段只记长度），
//!   查询参数只记名字，丢掉 userinfo 与 fragment；其他 scheme 只记 scheme（+ 主机）。
//! - 同一标签连续快速的导航（重定向链 / 登录死循环）按 [`Chain`] 归成一串：前
//!   [`DETAILED_HOPS`] 跳逐条记，之后每 [`SUMMARY_EVERY`] 跳记一条合并汇总，其余降到 debug。
//! - 页内新开标签时记下「哪个标签、哪个身份发起」，前端随后建标签时按 URL 认领，
//!   创建日志里写出 `opener` 与两边的身份（没有来源就记 none）。

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use url::Url;

const TARGET: &str = "stabledge::browser_tab";
/// 两次导航间隔超过它就算新的一串（重定向链 / 死循环通常在一两秒内连发）。
const CHAIN_GAP: Duration = Duration::from_secs(5);
/// 一串里前这么多跳逐条记 info。
pub(super) const DETAILED_HOPS: u32 = 12;
/// 超过 [`DETAILED_HOPS`] 后每这么多跳记一条汇总。
pub(super) const SUMMARY_EVERY: u32 = 20;
const MAX_SEGMENT: usize = 32;
const MAX_PATH: usize = 160;
const MAX_PARAMS: usize = 16;
const MAX_CHAIN_HOSTS: usize = 32;
const MAX_TRACKED: usize = 128;
/// 新窗口请求等前端建标签的时限。
const OPEN_REQUEST_TTL: Duration = Duration::from_secs(60);
const MAX_OPEN_REQUESTS: usize = 32;

/// 日志用 URL：`https://host[:port]/path?name1&name2`，不含参数值、userinfo 与 fragment。
pub(super) fn redact_for_log(url: &Url) -> String {
    let scheme = url.scheme();
    let host = url.host_str().filter(|h| !h.is_empty());
    let Some(host) = host.filter(|_| matches!(scheme, "http" | "https")) else {
        return match host {
            Some(h) => format!("{scheme}://{h}"),
            None => format!("{scheme}:<opaque>"),
        };
    };
    let mut out = match url.port() {
        Some(port) => format!("{scheme}://{host}:{port}"),
        None => format!("{scheme}://{host}"),
    };
    out.push_str(&redact_path(url.path()));
    let names = param_names(url);
    if !names.is_empty() {
        out.push('?');
        out.push_str(&names.join("&"));
    }
    out
}

/// 相对 `base` 解析 `Location` 再脱敏；解析不了只记 `<unparsed>`。
#[cfg(any(windows, test))]
pub(super) fn redact_location(base: Option<&str>, location: &str) -> String {
    let resolved = match base.and_then(|b| Url::parse(b).ok()) {
        Some(b) => b.join(location),
        None => Url::parse(location),
    };
    resolved.map_or_else(|_| "<unparsed>".to_string(), |u| redact_for_log(&u))
}

fn shorten(text: &str) -> String {
    let n = text.chars().count();
    if n > MAX_SEGMENT {
        format!("<{n}>")
    } else {
        text.to_string()
    }
}

fn redact_path(path: &str) -> String {
    let mut out = String::new();
    for seg in path.split('/').skip(1) {
        if out.len() >= MAX_PATH {
            out.push_str("/…");
            break;
        }
        out.push('/');
        out.push_str(&shorten(seg));
    }
    if out.is_empty() {
        out.push('/');
    }
    out
}

fn param_names(url: &Url) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for (name, _) in url.query_pairs() {
        let name = shorten(&name);
        if names.contains(&name) {
            continue;
        }
        if names.len() == MAX_PARAMS {
            names.push("…".into());
            break;
        }
        names.push(name);
    }
    names
}

/// 一个标签上的一串连续导航。
#[derive(Debug, Default)]
pub(super) struct Chain {
    last: Option<Instant>,
    hops: u32,
    hosts: Vec<String>,
}

/// [`Chain::step`] 的结论：这一跳怎么记。
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Hop {
    /// 逐条记：第几跳、这一跳的主机在本串里是否出现过（出现过多半是在绕圈）。
    Detail { hop: u32, repeat_host: bool },
    /// 合并汇总：已到第几跳、本串出现过几个不同主机。
    Summary { hop: u32, hosts: usize },
    /// 本跳只记 debug。
    Skip,
}

impl Chain {
    pub(super) fn step(&mut self, now: Instant, host: &str) -> Hop {
        let fresh = self
            .last
            .is_none_or(|t| now.saturating_duration_since(t) > CHAIN_GAP);
        if fresh {
            self.hops = 0;
            self.hosts.clear();
        }
        self.last = Some(now);
        self.hops = self.hops.saturating_add(1);
        let repeat_host = self.hosts.iter().any(|h| h == host);
        if !repeat_host && self.hosts.len() < MAX_CHAIN_HOSTS {
            self.hosts.push(host.to_string());
        }
        if self.hops <= DETAILED_HOPS {
            Hop::Detail {
                hop: self.hops,
                repeat_host,
            }
        } else if self.hops.is_multiple_of(SUMMARY_EVERY) {
            Hop::Summary {
                hop: self.hops,
                hosts: self.hosts.len(),
            }
        } else {
            Hop::Skip
        }
    }
}

static CHAINS: LazyLock<Mutex<HashMap<String, Chain>>> = LazyLock::new(Default::default);

/// 在 `key`（如 `nav:<tab>`）这串上走一跳；跟踪的串过多时丢掉最久没动的。
pub(super) fn step(key: &str, host: &str) -> Hop {
    let Ok(mut chains) = CHAINS.lock() else {
        return Hop::Skip;
    };
    if !chains.contains_key(key) && chains.len() >= MAX_TRACKED {
        let oldest = chains
            .iter()
            .min_by_key(|(_, c)| c.last)
            .map(|(k, _)| k.clone());
        if let Some(oldest) = oldest {
            chains.remove(&oldest);
        }
    }
    let chain = chains.entry(key.to_string()).or_default();
    chain.step(Instant::now(), host)
}

/// 顶层导航开始（`on_navigation` 放行后）。
pub(super) fn navigating(op: &'static str, tab_id: &str, target: &Url) {
    let url = redact_for_log(target);
    match step(&format!("nav:{tab_id}"), target.host_str().unwrap_or("")) {
        Hop::Detail { hop, repeat_host } => {
            tracing::info!(target: TARGET, op, tab_id, hop, repeat_host, url = %url, "browser webview navigating")
        }
        Hop::Summary { hop, hosts } => {
            tracing::info!(target: TARGET, op, tab_id, hop, hosts, url = %url, "browser webview still navigating rapidly (merged; possible redirect loop)")
        }
        Hop::Skip => {
            tracing::debug!(target: TARGET, op, tab_id, url = %url, "browser webview navigating")
        }
    }
}

#[derive(Debug, Clone)]
struct OpenRequest {
    url: String,
    opener_tab: String,
    opener_identity: String,
    at: Instant,
}

static OPEN_REQUESTS: LazyLock<Mutex<Vec<OpenRequest>>> = LazyLock::new(Default::default);

/// 比对用的 URL：规范化后去掉 fragment；解析不了就用原文。
fn match_key(url: &str) -> String {
    match Url::parse(url) {
        Ok(mut u) => {
            u.set_fragment(None);
            u.to_string()
        }
        Err(_) => url.to_string(),
    }
}

/// 记下「`opener_tab`（身份 `opener_identity`）请求在新标签打开 `url`」。
pub(super) fn note_open_request(url: &str, opener_tab: &str, opener_identity: &str) {
    let Ok(mut list) = OPEN_REQUESTS.lock() else {
        return;
    };
    list.retain(|r| r.at.elapsed() <= OPEN_REQUEST_TTL);
    if list.len() >= MAX_OPEN_REQUESTS {
        list.remove(0);
    }
    list.push(OpenRequest {
        url: match_key(url),
        opener_tab: opener_tab.to_string(),
        opener_identity: opener_identity.to_string(),
        at: Instant::now(),
    });
}

/// 认领 `url` 对应的最近一次新窗口请求，返回 `(来源标签, 来源身份)`。
pub(super) fn take_opener(url: &Url) -> Option<(String, String)> {
    let mut list = OPEN_REQUESTS.lock().ok()?;
    list.retain(|r| r.at.elapsed() <= OPEN_REQUEST_TTL);
    let key = match_key(url.as_str());
    let index = list.iter().rposition(|r| r.url == key)?;
    let found = list.remove(index);
    Some((found.opener_tab, found.opener_identity))
}

/// 页内请求新开标签（已决定交给前端开标签时）。`via`：`script` = 宿主脚本伪 scheme，
/// `native` = 页面自己的 `window.open` / `target=_blank`。
pub(super) fn new_window(
    op: &'static str,
    tab_id: &str,
    identity_id: &str,
    target: &Url,
    open_url: &str,
) {
    note_open_request(open_url, tab_id, identity_id);
    let via = match crate::commands::browser_open::resolve_open_tab_url(target) {
        Some(_) => "script",
        None => "native",
    };
    let url =
        Url::parse(open_url).map_or_else(|_| "<unparsed>".to_string(), |u| redact_for_log(&u));
    tracing::info!(target: TARGET, op, tab_id, identity_id, via, url = %url, "browser webview requested new tab");
}

/// 新建标签 WebView 的日志：带身份与来源标签、来源身份（认领不到记 none）。
/// 复用已有 WebView 的两条日志留在 `create.rs`，只补 `identity_id`。
pub(super) fn created(op: &'static str, label: &str, url: &Url, identity_id: &str) {
    let (opener, opener_identity) =
        take_opener(url).unwrap_or_else(|| ("none".into(), "none".into()));
    let (opener, opener_identity) = (opener.as_str(), opener_identity.as_str());
    let inherited = opener != "none" && opener_identity == identity_id;
    tracing::info!(target: TARGET, op, label, identity_id, opener, opener_identity, inherited, url = %redact_for_log(url), reused = false, "created browser webview");
}
