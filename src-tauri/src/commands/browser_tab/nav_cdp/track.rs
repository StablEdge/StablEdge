//! 文档请求跟踪与事件解析（纯逻辑，跨平台可测）：CDP 事件 JSON → 待记的 [`Line`]。
//! 只取 Cookie 名、domain 与拦截原因，从不读值。

use super::super::nav_log::{redact_for_log, redact_location};
use serde_json::Value;
use std::collections::VecDeque;
use url::Url;

const MAX_DOCS: usize = 32;
const MAX_HOPS: usize = 24;
const MAX_LISTED: usize = 24;
/// 与「这个请求该不该带」无关的拦截原因：Cookie 本来就不属于这个 URL，不列出只计数。
const IRRELEVANT: [&str; 3] = ["DomainMismatch", "NotOnPath", "PathMismatch"];

/// 一个文档请求：各跳 URL（重定向沿用同一 requestId）与已收到的响应数。
#[derive(Debug)]
struct Doc {
    id: String,
    main: Option<bool>,
    urls: Vec<String>,
    responses: usize,
}

/// 一个标签的文档请求跟踪。
#[derive(Debug, Default)]
pub(in crate::commands::browser_tab) struct DocTracker {
    /// 主框架 id（`Page.getFrameTree` 取到前为 `None`，此时主 / 子框架记 unknown）。
    main_frame: Option<String>,
    docs: VecDeque<Doc>,
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn header<'a>(headers: &'a Value, name: &str) -> Option<&'a str> {
    let map = headers.as_object()?;
    let (_, value) = map.iter().find(|(k, _)| k.eq_ignore_ascii_case(name))?;
    value.as_str()
}

fn redact_str(url: &str) -> String {
    Url::parse(url).map_or_else(|_| "<unparsed>".to_string(), |u| redact_for_log(&u))
}

/// `Set-Cookie` 行 → `name@domain`；没有 `Domain` 属性记 `@host`（host-only）。不碰值。
pub(in crate::commands::browser_tab) fn name_at_domain(line: &str) -> String {
    let mut parts = line.split(';');
    let pair = parts.next().unwrap_or("");
    let name = pair.split('=').next().unwrap_or("").trim();
    let domain = parts
        .filter_map(|attr| attr.split_once('='))
        .find(|(k, _)| k.trim().eq_ignore_ascii_case("domain"))
        .map(|(_, v)| v.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "host".into());
    format!("{name}@{domain}")
}

/// CDP 的 `{cookie:{name,domain}, cookieLine?}` → `name@domain`。
fn cookie_label(item: &Value) -> String {
    match item.get("cookie") {
        Some(c) => format!("{}@{}", str_of(c, "name"), str_of(c, "domain")),
        None => name_at_domain(str_of(item, "cookieLine")),
    }
}

fn reasons(item: &Value) -> Vec<String> {
    let list = item.get("blockedReasons").and_then(Value::as_array);
    let list = list.map(|l| l.iter().filter_map(Value::as_str).map(str::to_string));
    list.map(Iterator::collect).unwrap_or_default()
}

fn capped(mut list: Vec<String>) -> Vec<String> {
    if list.len() > MAX_LISTED {
        let rest = list.len() - MAX_LISTED;
        list.truncate(MAX_LISTED);
        list.push(format!("…+{rest}"));
    }
    list
}

/// 一条待记的日志（纯数据，便于单测）。`main`：是否主框架，未知为 `None`。
#[derive(Debug, PartialEq, Eq)]
pub(in crate::commands::browser_tab) enum Line {
    Redirect {
        main: Option<bool>,
        status: i64,
        from: String,
        to: String,
    },
    Response {
        main: Option<bool>,
        status: i64,
        url: String,
        location: Option<String>,
        set_cookies: Vec<String>,
        blocked: Vec<String>,
    },
    RequestCookies {
        main: Option<bool>,
        url: String,
        sent: Vec<String>,
        blocked: Vec<String>,
        unrelated: usize,
    },
}

impl DocTracker {
    pub(in crate::commands::browser_tab) fn set_main_frame(&mut self, id: &str) {
        self.main_frame = Some(id.to_string());
    }

    fn doc_mut(&mut self, id: &str) -> Option<&mut Doc> {
        self.docs.iter_mut().find(|d| d.id == id)
    }

    /// 处理一条事件，返回要记的日志；不是已登记的文档请求就返回 `None`。
    pub(in crate::commands::browser_tab) fn handle(
        &mut self,
        event: &str,
        v: &Value,
    ) -> Option<Line> {
        let id = str_of(v, "requestId");
        match event {
            "Network.requestWillBeSent" => self.on_request(id, v),
            "Network.responseReceivedExtraInfo" => {
                let doc = self.doc_mut(id)?;
                // 第 k 个响应对应第 k 跳 URL（同一 requestId 的重定向依次追加）。
                let url = doc.urls.get(doc.responses).or(doc.urls.last()).cloned();
                doc.responses += 1;
                let main = doc.main;
                let headers = v.get("headers").unwrap_or(&Value::Null);
                let location =
                    header(headers, "location").map(|l| redact_location(url.as_deref(), l));
                let lines = header(headers, "set-cookie").unwrap_or("").lines();
                let set_cookies: Vec<String> = lines
                    .filter(|l| !l.trim().is_empty())
                    .map(name_at_domain)
                    .collect();
                let items = v.get("blockedCookies").and_then(Value::as_array);
                let blocked: Vec<String> = items
                    .into_iter()
                    .flatten()
                    .map(|i| format!("{}:{}", cookie_label(i), reasons(i).join("|")))
                    .collect();
                let status = v.get("statusCode").and_then(Value::as_i64).unwrap_or(0);
                let url = url.as_deref().map_or_else(|| "-".to_string(), redact_str);
                let (set_cookies, blocked) = (capped(set_cookies), capped(blocked));
                Some(Line::Response {
                    main,
                    status,
                    url,
                    location,
                    set_cookies,
                    blocked,
                })
            }
            "Network.requestWillBeSentExtraInfo" => {
                let doc = self.doc_mut(id)?;
                let (main, url) = (
                    doc.main,
                    doc.urls
                        .last()
                        .map_or_else(|| "-".to_string(), |u| redact_str(u)),
                );
                let (mut sent, mut blocked, mut unrelated) = (Vec::new(), Vec::new(), 0);
                for item in v
                    .get("associatedCookies")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    let why = reasons(item);
                    if why.is_empty() {
                        sent.push(cookie_label(item));
                    } else if why.iter().all(|r| IRRELEVANT.contains(&r.as_str())) {
                        unrelated += 1;
                    } else {
                        blocked.push(format!("{}:{}", cookie_label(item), why.join("|")));
                    }
                }
                Some(Line::RequestCookies {
                    main,
                    url,
                    sent: capped(sent),
                    blocked: capped(blocked),
                    unrelated,
                })
            }
            _ => None,
        }
    }

    fn on_request(&mut self, id: &str, v: &Value) -> Option<Line> {
        if str_of(v, "type") != "Document" || id.is_empty() {
            return None;
        }
        let url = v
            .get("request")
            .map_or("", |r| str_of(r, "url"))
            .to_string();
        let frame = str_of(v, "frameId");
        let main = self.main_frame.as_deref().map(|m| m == frame);
        let redirect = v.get("redirectResponse");
        if let Some(doc) = self.doc_mut(id) {
            if doc.urls.len() < MAX_HOPS {
                doc.urls.push(url.clone());
            }
        } else {
            if self.docs.len() >= MAX_DOCS {
                self.docs.pop_front();
            }
            let doc = Doc {
                id: id.to_string(),
                main,
                urls: vec![url.clone()],
                responses: 0,
            };
            self.docs.push_back(doc);
        }
        let redirect = redirect?;
        let status = redirect.get("status").and_then(Value::as_i64).unwrap_or(0);
        let (from, to) = (redact_str(str_of(redirect, "url")), redact_str(&url));
        Some(Line::Redirect {
            main,
            status,
            from,
            to,
        })
    }
}
