//! 网页窗口的纯判定：https、origin 规范化、公共后缀 / 注册域、私网目标、导航放行、标题。
//!
//! 安装校验（`manifest::validate_v3_window_web`）与运行时（导航回调、标题）共用这里，
//! 保证「装得上的清单」与「运行时放行的地址」是同一套规则。

use std::collections::HashSet;
use std::sync::LazyLock;

use url::{Host, Url};

#[cfg(feature = "gui")]
use super::title_i18n::TitleLocale;

/// 网页窗口只接受的协议。
pub(crate) const WEB_SCHEME: &str = "https";
/// 子 WebView 创建时的占位页：加固完成前不加载任何远端内容。
#[cfg(feature = "gui")]
pub(crate) const BLANK_URL: &str = "about:blank";
/// 子框架可以停留的空白文档（不发请求、不带来源）。
#[cfg(feature = "gui")]
const FRAME_BLANK_URLS: &[&str] = &[BLANK_URL, "about:srcdoc"];
/// 白名单 origin 里禁止出现的通配符（不支持 `*.example.com`）。
const WILDCARD: char = '*';
const LABEL_SEPARATOR: char = '.';

/// 内置公共后缀表的真相源（`plugin/protocol/v3/public-suffixes.json`），与
/// `scripts/plugin-manifest-window-web.mjs` 共用。
const PUBLIC_SUFFIXES_JSON: &str =
    include_str!("../../../../../plugin/protocol/v3/public-suffixes.json");

#[derive(serde::Deserialize)]
struct PublicSuffixTable {
    multi_label: Vec<String>,
}

/// 多级公共后缀与共享托管后缀。单级顶级域一律按公共后缀处理（PSL 默认规则 `*`），
/// 不在表里。表不完整属于已知风险，见方案 §3.1。内置 JSON 解析失败则为空表（测试会拦下）。
static MULTI_LABEL_PUBLIC_SUFFIXES: LazyLock<HashSet<String>> = LazyLock::new(|| {
    serde_json::from_str::<PublicSuffixTable>(PUBLIC_SUFFIXES_JSON)
        .map(|table| table.multi_label.into_iter().collect())
        .unwrap_or_default()
});

/// 导航判定结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NavigationDecision {
    Allow,
    /// 非 https（http、file、data、自定义协议等）。
    BlockScheme,
    /// 本机 / 私网 / 元数据地址。
    BlockPrivateTarget,
    /// 不在白名单 origin 内（含重定向越界）。
    BlockOutsideAllowlist,
}

impl NavigationDecision {
    pub(crate) fn allowed(self) -> bool {
        self == Self::Allow
    }
}

/// 网页窗口的放行范围。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WebScope {
    /// L2：只放行这些规范化后的 origin（`https://host[:port]`）。
    Allowlist(Vec<String>),
    /// L3：任意公网 https（协议与私网规则仍然生效）。
    Any,
}

/// 解析成 https 绝对地址；不是 https 返回 `None`。
pub(crate) fn parse_https(raw: &str) -> Option<Url> {
    let url = Url::parse(raw.trim()).ok()?;
    (url.scheme() == WEB_SCHEME && url.host().is_some()).then_some(url)
}

/// 主机是否为非公网目标（字面量 IP、localhost、`*.local` 等；不查 DNS）。
pub(crate) fn is_private_target(url: &Url) -> bool {
    url.host()
        .is_none_or(|host| crate::plugin::host_net::is_non_public_host(&host))
}

/// 白名单项规范化：只接受 `https://host[:port]`（不带路径、查询、片段、账号、通配符），
/// 返回规范 origin（小写、punycode、省略默认端口）；不合格返回 `None`。
pub(crate) fn normalize_origin(raw: &str) -> Option<String> {
    if raw.contains(WILDCARD) {
        return None;
    }
    let url = parse_https(raw)?;
    let bare = url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none();
    if !bare {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

/// 主机名对应的公共后缀标签数（未命中内置表时按单级顶级域）。
fn public_suffix_labels(labels: &[&str]) -> usize {
    (0..labels.len())
        .find(|start| MULTI_LABEL_PUBLIC_SUFFIXES.contains(&labels[*start..].join(".")))
        .map_or(1, |start| labels.len() - start)
}

/// 注册域（eTLD+1）。IP 返回其字面量；主机本身就是公共后缀时返回 `None`。
pub(crate) fn registrable_domain(host: &Host<&str>) -> Option<String> {
    let name = match host {
        Host::Domain(name) => name.trim_end_matches(LABEL_SEPARATOR).to_ascii_lowercase(),
        other => return Some(other.to_string()),
    };
    let labels: Vec<&str> = name.split(LABEL_SEPARATOR).collect();
    let suffix = public_suffix_labels(&labels);
    (labels.len() > suffix).then(|| labels[labels.len() - suffix - 1..].join("."))
}

/// 主机本身是不是公共后缀（`com`、`co.uk`、`github.io` 等），白名单不允许。
pub(crate) fn is_public_suffix(host: &Host<&str>) -> bool {
    registrable_domain(host).is_none()
}

/// 完整主机（带非默认端口）。
#[cfg(feature = "gui")]
pub(crate) fn display_host(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

/// 主框架导航判定（含重定向）。
pub(crate) fn decide_navigation(raw: &str, scope: &WebScope) -> NavigationDecision {
    let Some(url) = parse_https(raw) else {
        return NavigationDecision::BlockScheme;
    };
    if is_private_target(&url) {
        return NavigationDecision::BlockPrivateTarget;
    }
    match scope {
        WebScope::Allowlist(origins) => {
            let origin = url.origin().ascii_serialization();
            if origins.contains(&origin) {
                NavigationDecision::Allow
            } else {
                NavigationDecision::BlockOutsideAllowlist
            }
        }
        WebScope::Any => NavigationDecision::Allow,
    }
}

/// 主框架在实际回调里的判定：创建时的占位页 `about:blank` 放行，其余见 [`decide_navigation`]。
#[cfg(feature = "gui")]
// macOS 的导航回调改用子框架规则（保护清单 §88），这里只在其它平台被调用（单测仍覆盖）。
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn decide_main_frame(raw: &str, scope: &WebScope) -> NavigationDecision {
    if raw == BLANK_URL {
        return NavigationDecision::Allow;
    }
    decide_navigation(raw, scope)
}

/// 子框架导航判定：空白文档放行，其余同主框架。
#[cfg(feature = "gui")]
pub(crate) fn decide_frame_navigation(raw: &str, scope: &WebScope) -> NavigationDecision {
    if FRAME_BLANK_URLS.contains(&raw) {
        return NavigationDecision::Allow;
    }
    decide_navigation(raw, scope)
}

/// 已提交的页面要不要写进标题：只写 https 页面。子 WebView 创建时的占位页 `about:blank`
/// 也会提交，它不改标题，窗口保留按起始地址合成的初始标题。
#[cfg(feature = "gui")]
pub(crate) fn is_titled_page(url: &Url) -> bool {
    url.scheme() == WEB_SCHEME
}

/// 宿主写入的网页窗口标题：`{插件名} · {注册域}（{完整主机}）`（括号与拦截提示按
/// `locale`，见 `title_i18n`）；完整主机与注册域相同时省略括号；`blocked` 为被拦截
/// 目标的注册域。
#[cfg(feature = "gui")]
pub(crate) fn compose_web_title(
    plugin_name: &str,
    url: &Url,
    blocked: Option<&str>,
    locale: TitleLocale,
) -> String {
    let separator = super::super::spec::TITLE_SEPARATOR;
    let name = plugin_name.trim();
    let host = display_host(url);
    let domain = url
        .host()
        .and_then(|value| registrable_domain(&value))
        .unwrap_or_else(|| host.clone());
    let (open, close) = locale.host_brackets();
    let mut title = if domain == host {
        format!("{name}{separator}{domain}")
    } else {
        format!("{name}{separator}{domain}{open}{host}{close}")
    };
    if let Some(target) = blocked {
        let mark = locale.blocked_mark();
        title.push_str(&format!("{separator}{mark}"));
        if !target.is_empty() {
            title.push_str(&format!(" {target}"));
        }
    }
    title
}

/// 被拦截目标在提示里的写法：能解析出主机就给注册域，否则只给协议名；
/// 地址解析不了时为空（标题只显示拦截提示）。
#[cfg(feature = "gui")]
pub(crate) fn blocked_label(raw: &str) -> String {
    match Url::parse(raw) {
        Ok(url) => url
            .host()
            .and_then(|host| registrable_domain(&host))
            .unwrap_or_else(|| format!("{}:", url.scheme())),
        Err(_) => String::new(),
    }
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
