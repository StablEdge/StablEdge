//! 浏览器标签与 `stabledge-preview` 协议之间的导航衔接（P8）。
//!
//! 对前端的契约：前端只看到、只传 `file://`。宿主在 create / navigate 时把工作区内的
//! `file:` 升级成预览 URL，页内跳转到 `file:` 时取消并改导航到预览 URL；发给前端的
//! `BROWSER_TAB_NAVIGATED` / `BROWSER_TAB_OPEN_REQUESTED` 再映射回 `file://`。
//! Agent 浏览器标签（`agent-*`）不走预览协议，仍按原 `file:` 口径。

use super::helpers::{ensure_file_url_in_scope, navigation_target_in_scope, op_err, redact_url};
use super::preview_protocol::{
    is_preview_url, preview_root_registered, preview_to_file_url, same_preview_resource,
    upgrade_file_url,
};
use crate::agent_browser::AGENT_BROWSER_TAB_PREFIX;
use crate::commands::error::SerializableError;
use crate::security::FileSecurityGuard;
use crate::state::AppState;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

use super::constants::{FILE_SCHEME, HOST_NAV_MARK_TTL};

/// 宿主自己发起、尚未进入 `on_navigation` 的导航。`target = None` 表示一次
/// 后退 / 前进（目标由历史栈决定，宿主不知道具体 URL）。
#[derive(Debug, Clone)]
struct HostNavMark {
    target: Option<Url>,
    at: Instant,
}

fn marks() -> &'static Mutex<HashMap<String, HostNavMark>> {
    static MARKS: OnceLock<Mutex<HashMap<String, HostNavMark>>> = OnceLock::new();
    MARKS.get_or_init(Default::default)
}

fn put_mark(label: &str, target: Option<Url>) {
    if let Ok(mut map) = marks().lock() {
        map.insert(
            label.to_string(),
            HostNavMark {
                target,
                at: Instant::now(),
            },
        );
    }
}

/// 宿主即将把 `label` 导航到 `target`；只对预览 URL 记标记。
pub(super) fn mark_host_navigation(label: &str, target: &Url) {
    if is_preview_url(target) {
        put_mark(label, Some(target.clone()));
    }
}

/// 宿主即将对 `label` 执行 history.back / forward。
pub(super) fn mark_history_step(label: &str) {
    put_mark(label, None);
}

/// 判断标记是否覆盖本次导航，并按需消费。
///
/// 后退 / 前进标记（`target = None`）被下一次导航无条件消费，避免「后退到远端页」留下的
/// 标记被该远端页随后的脚本导航利用；指定目标的标记只在命中或过期时消费，页面自己抢先发起
/// 的无关导航不会把宿主的标记吃掉（它也无法利用：目标必须完全相同）。
fn take_mark(label: &str, target: &Url, now: Instant) -> bool {
    let Ok(mut map) = marks().lock() else {
        return false;
    };
    let Some(mark) = map.get(label) else {
        return false;
    };
    let covers = mark_covers(mark, target, now, HOST_NAV_MARK_TTL);
    let expired = now.saturating_duration_since(mark.at) > HOST_NAV_MARK_TTL;
    if covers || expired || mark.target.is_none() {
        map.remove(label);
    }
    covers
}

fn mark_covers(mark: &HostNavMark, target: &Url, now: Instant, ttl: Duration) -> bool {
    now.saturating_duration_since(mark.at) <= ttl
        && mark
            .target
            .as_ref()
            .is_none_or(|expected| expected == target || same_preview_resource(expected, target))
}

/// 标签当前已提交文档的 URL，由 `on_page_load(Started)` 写入、`on_navigation` 读取。
///
/// 不在导航回调里调 `Webview::url()`：回调跑在 UI 线程的 WebView2 事件里，再经运行时
/// 同步取值有重入风险。
pub(super) type CurrentPage = Arc<Mutex<Option<Url>>>;

pub(super) fn record_page(current: &CurrentPage, url: &Url) {
    if let Ok(mut slot) = current.lock() {
        *slot = Some(url.clone());
    }
}

pub(super) fn current_page(current: &CurrentPage) -> Option<Url> {
    current.lock().ok().and_then(|slot| slot.clone())
}

/// 该标签是否使用预览协议（Agent 浏览器标签不用）。
pub(super) fn tab_uses_preview(tab_id: &str) -> bool {
    !tab_id.starts_with(AGENT_BROWSER_TAB_PREFIX)
}

/// 页内导航判定结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum NavDecision {
    Allow,
    Deny,
    /// 取消本次导航，改由宿主异步导航到给定预览 URL。
    Redirect(Url),
}

/// 页内导航的纯判定。
///
/// - `file:`：预览标签按范围升级为预览 URL（越界 / 锁忙则拒）；Agent 标签按原口径只做范围校验；
/// - 预览 URL：Agent 标签拒绝；root 未登记拒绝；宿主标记覆盖、或当前页本就是预览页才放行
///   （远端页面不能把标签顶层导航到本地预览）；
/// - 其它 scheme 放行（scheme 白名单在 create / navigate 入口已管）。
pub(super) fn decide_navigation(
    target: &Url,
    uses_preview: bool,
    current: Option<&Url>,
    host_marked: bool,
    upgrade: impl FnOnce(&Url) -> Result<Url, String>,
    file_in_scope: impl FnOnce(&Url) -> bool,
) -> NavDecision {
    if target.scheme() == FILE_SCHEME {
        if !uses_preview {
            return if file_in_scope(target) {
                NavDecision::Allow
            } else {
                NavDecision::Deny
            };
        }
        return upgrade(target).map_or(NavDecision::Deny, NavDecision::Redirect);
    }
    if !is_preview_url(target) {
        return NavDecision::Allow;
    }
    let from_preview = current.is_some_and(is_preview_url);
    if uses_preview && preview_root_registered(target) && (host_marked || from_preview) {
        NavDecision::Allow
    } else {
        NavDecision::Deny
    }
}

/// `on_navigation` 用的入口：同步取 fs_guard（`try_read`，忙即拒）与当前 URL。
pub(super) fn decide_in_callback(
    op: &'static str,
    tab_id: &str,
    label: &str,
    fs_guard: &tokio::sync::RwLock<FileSecurityGuard>,
    current: Option<&Url>,
    target: &Url,
) -> NavDecision {
    let host_marked = take_mark(label, target, Instant::now());
    // 回调跑在 UI 线程、不能 await：守卫正被写者持有时按拒绝处理（fail-closed）。
    let decision = decide_navigation(
        target,
        tab_uses_preview(tab_id),
        current,
        host_marked,
        |file| match fs_guard.try_read() {
            Ok(g) => upgrade_file_url(&g, file),
            Err(_) => Err("fs guard busy".to_string()),
        },
        |file| navigation_target_in_scope(op, tab_id, fs_guard, file),
    );
    if decision == NavDecision::Deny {
        tracing::warn!(
            target: "stabledge::browser_tab",
            op = op, tab_id = tab_id, url = %redact_url(target),
            "browser webview navigation blocked"
        );
    }
    decision
}

/// 前端直接传入预览 URL 时的闸门：只给非 Agent 标签，且 root 必须已登记。
pub(super) fn admit_direct_preview_url(tab_id: &str, url: &Url) -> bool {
    tab_uses_preview(tab_id) && preview_root_registered(url)
}

/// create / navigate 入口：`file:` 先过范围校验再升级；直接传入的预览 URL 要求
/// root 已登记且是非 Agent 标签。返回真正交给 WebView 的 URL。
pub(super) async fn prepare_tab_url(
    op: &'static str,
    state: &AppState,
    tab_id: &str,
    url: Url,
) -> Result<Url, SerializableError> {
    if is_preview_url(&url) {
        if admit_direct_preview_url(tab_id, &url) {
            return Ok(url);
        }
        return Err(op_err(op, "preview url not available for this tab"));
    }
    ensure_file_url_in_scope(op, state, &url).await?;
    if url.scheme() != FILE_SCHEME || !tab_uses_preview(tab_id) {
        return Ok(url);
    }
    let guard = state.fs_guard.read().await;
    upgrade_file_url(&guard, &url).map_err(|e| op_err(op, e))
}

/// 发给前端的 URL：预览 URL 映射回 `file://`（保留 query / fragment）；映射失败时
/// 原样发出并记 warn，绝不发空值。
pub(super) fn url_for_frontend(op: &'static str, url: &Url) -> String {
    if !is_preview_url(url) {
        return url.to_string();
    }
    match preview_to_file_url(url) {
        Some(file) => file.to_string(),
        None => {
            tracing::warn!(
                target: "stabledge::browser_tab",
                op = op, url = %redact_url(url),
                "preview url has no registered root; emitting it unmapped"
            );
            url.to_string()
        }
    }
}

/// [`url_for_frontend`] 的字符串版本（新标签请求等只拿到字符串的出口）。
pub(super) fn string_for_frontend(op: &'static str, raw: String) -> String {
    match Url::parse(&raw) {
        Ok(url) if is_preview_url(&url) => url_for_frontend(op, &url),
        _ => raw,
    }
}

/// `on_navigation` 返回 Redirect 后，异步把标签导航到预览 URL（不在回调里重入 Navigate）。
pub(super) fn spawn_redirect(op: &'static str, webview: Option<tauri::Webview>, target: Url) {
    let Some(webview) = webview else {
        return;
    };
    crate::runtime::spawn_background(async move {
        mark_host_navigation(webview.label(), &target);
        if let Err(e) = webview.navigate(target) {
            tracing::warn!(
                target: "stabledge::browser_tab",
                op = op, label = webview.label(), error = %e,
                "redirect file navigation to preview failed"
            );
        }
    });
}

/// 后退 / 前进：先记历史标记再执行脚本，让回到预览页的历史导航能通过判定。
pub(super) fn history_step(
    op: &'static str,
    webview: &tauri::Webview,
    script: &str,
) -> Result<(), SerializableError> {
    mark_history_step(webview.label());
    webview.eval(script).map_err(|e| op_err(op, e.to_string()))
}

#[cfg(test)]
pub(super) fn mark_covers_for_test(
    target: Option<Url>,
    age: Duration,
    probe: &Url,
    ttl: Duration,
) -> bool {
    let now = Instant::now();
    let at = now.checked_sub(age).unwrap_or(now);
    mark_covers(&HostNavMark { target, at }, probe, now, ttl)
}
