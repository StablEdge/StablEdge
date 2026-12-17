//! [`CookieRecord`] 与 CDP Cookie 结构之间的映射，以及按目标站点过滤（全部是纯函数）。
//!
//! 注入参数（`Storage.setCookies` / `Network.setCookie` 的 `CookieParam`）的规则：
//! - host-only Cookie（`domain` 不以 `.` 开头）只传 `url=<scheme>://host/path`、不传 `domain`，
//!   否则 Chromium 会把它当成域 Cookie，作用范围被放大到所有子域；scheme 按原 Cookie 的
//!   `secure` 选（true → https，否则 http）：一律用 https 会让 Chromium 把非 secure 的
//!   Cookie 存成 Secure，只走 http 的站点就发不出登录态；
//! - `__Host-` 前缀必须 secure、path 为 `/`、不带 `domain`；`__Secure-` 必须 secure；
//!   不满足的条目视为非法、跳过并计数，不让它拖累整批；
//! - `sameSite=None` 却不是 secure 的条目 Chromium 会拒收，去掉 `sameSite` 退回浏览器默认（Lax）；
//! - 带 `partitionKey`（CHIPS 分区 Cookie）的原样透传：来源是同为 Chromium 内核的
//!   WebView2，字段形状与 Edge 的 CDP 版本一致。

use super::{cookie_covers_host, CookieRecord};
use crate::agent_browser::edge::antibot::registrable_domain;
use serde_json::{json, Value};
use std::collections::BTreeSet;

const HOST_PREFIX: &str = "__Host-";
const SECURE_PREFIX: &str = "__Secure-";
const SAME_SITE_NONE: &str = "None";
const ROOT_PATH: &str = "/";
/// host-only Cookie 拼 `url` 用的 scheme：secure 的用 https，其余用 http。
const SCHEME_SECURE: &str = "https";
const SCHEME_INSECURE: &str = "http";

pub use super::notes::InjectReport;

/// 一批记录转换后的结果：合法的参数与被判非法跳过的条数。
#[derive(Debug, Default)]
pub struct PreparedCookies {
    pub params: Vec<Value>,
    pub invalid: usize,
}

/// Cookie 名是否合法（RFC 6265 token：非空、无空白 / 控制字符 / 分隔符）。
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_graphic() && !matches!(c, ';' | '=' | ',' | '"' | '\\'))
}

/// 规范化后的主机名；空、含路径或端口分隔符的视为非法。
fn cookie_host(domain: &str) -> Option<String> {
    let host = domain.trim_start_matches('.').to_ascii_lowercase();
    (!host.is_empty() && !host.contains(['/', ':', ' '])).then_some(host)
}

/// 单条记录转成 `CookieParam`；非法条目返回 `None`。
pub fn to_cdp_cookie(c: &CookieRecord) -> Option<Value> {
    if !valid_name(&c.name) || c.value.contains([';', '\r', '\n']) {
        return None;
    }
    let host = cookie_host(&c.domain)?;
    let host_prefixed = c.name.starts_with(HOST_PREFIX);
    if (host_prefixed || c.name.starts_with(SECURE_PREFIX)) && !c.secure {
        return None;
    }
    let path = if host_prefixed || !c.path.starts_with('/') {
        ROOT_PATH
    } else {
        c.path.as_str()
    };
    let host_only = host_prefixed || !c.domain.starts_with('.');
    let mut v = json!({
        "name": c.name,
        "value": c.value,
        "path": path,
        "secure": c.secure,
        "httpOnly": c.http_only,
    });
    if host_only {
        let scheme = if c.secure {
            SCHEME_SECURE
        } else {
            SCHEME_INSECURE
        };
        v["url"] = Value::String(format!("{scheme}://{host}{path}"));
    } else {
        v["domain"] = Value::String(format!(".{host}"));
    }
    if let Some(exp) = c.expires {
        v["expires"] = json!(exp);
    }
    match c.same_site.as_deref() {
        Some(SAME_SITE_NONE) if !c.secure => {}
        Some(ss) => v["sameSite"] = Value::String(ss.to_string()),
        None => {}
    }
    if let Some(key) = c.partition_key.as_ref().filter(|k| !k.is_null()) {
        v["partitionKey"] = key.clone();
    }
    Some(v)
}

/// 批量转换：非法条目只计数，不影响其它条目。
pub fn to_cdp_cookies(records: &[CookieRecord]) -> PreparedCookies {
    let mut out = PreparedCookies::default();
    for record in records {
        match to_cdp_cookie(record) {
            Some(param) => out.params.push(param),
            None => out.invalid += 1,
        }
    }
    out
}

fn str_field(c: &Value, key: &str, default: &str) -> String {
    c.get(key)
        .and_then(Value::as_str)
        .unwrap_or(default)
        .to_string()
}

/// 解析 `Network.getAllCookies` / `Storage.getCookies` 的结果；`session=true` 或
/// `expires<=0` 记为会话 Cookie。
pub fn from_cdp_cookies(result: &Value) -> Vec<CookieRecord> {
    let Some(arr) = result.get("cookies").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|c| {
            let name = c.get("name")?.as_str()?.to_string();
            let session = c.get("session").and_then(Value::as_bool).unwrap_or(false);
            let expires = c
                .get("expires")
                .and_then(Value::as_f64)
                .filter(|e| !session && *e > 0.0);
            Some(CookieRecord {
                name,
                value: str_field(c, "value", ""),
                domain: str_field(c, "domain", ""),
                path: str_field(c, "path", ROOT_PATH),
                expires,
                http_only: c.get("httpOnly").and_then(Value::as_bool).unwrap_or(false),
                secure: c.get("secure").and_then(Value::as_bool).unwrap_or(false),
                same_site: c
                    .get("sameSite")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                partition_key: c.get("partitionKey").filter(|k| !k.is_null()).cloned(),
            })
        })
        .collect()
}

/// 只保留目标主机所在站点（可注册域名，近似 eTLD+1）及其子域的 Cookie。
///
/// 比「只取覆盖目标主机的 Cookie」宽：`www.example.com` 也会带上 `login.example.com`
/// 的 host-only Cookie，站内跳到登录子域时不再丢登录态；但不会越过站点边界。
pub fn filter_for_site(records: Vec<CookieRecord>, target_host: &str) -> Vec<CookieRecord> {
    let site = registrable_domain(target_host);
    if site.is_empty() {
        return Vec::new();
    }
    records
        .into_iter()
        .filter(|c| cookie_host(&c.domain).is_some_and(|h| cookie_covers_host(&site, &h)))
        .collect()
}

/// 记录涉及的可注册域名（去重排序），用于不含值的摘要。
pub fn site_domains(records: &[CookieRecord]) -> Vec<String> {
    records
        .iter()
        .filter_map(|c| cookie_host(&c.domain))
        .map(|h| registrable_domain(&h))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[cfg(test)]
#[path = "cdp_tests.rs"]
mod tests;
