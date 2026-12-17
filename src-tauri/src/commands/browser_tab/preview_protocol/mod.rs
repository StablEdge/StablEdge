//! `stabledge-preview` 自定义协议：给浏览器标签预览本地 HTML（P8）。
//!
//! `file://` 下 Chromium 把每个文件当成不透明 origin：`<script type=module>` 与
//! `fetch()` 本地文件都会被 CORS 拒掉。宿主把工作区内的 `file:` URL 升级成
//! `<preview-origin>/<root-id>/<相对路径>`，同一根下的资源同源，module 与 fetch 都能用。
//!
//! 安全判定（依次，任一失败即拒）：
//! 1. [`check_method`]：只接受 GET / HEAD（405）；
//! 2. [`label_may_use_preview`]：只服务非 Agent 的浏览器标签（403）——app 级协议会注册到
//!    所有 webview，主窗口、插件窗口与 Agent 浏览器都不能借它读本地文件；
//! 3. [`request_site_allowed`]：`Sec-Fetch-Site` 为跨站时拒绝，缺失时以 `Origin` /
//!    `Referer` 兜底（403）；
//! 4. [`serve_resolve::resolve_file`]：逐段解码拒绝 `..` 等非法段（400）、未知 root-id（404）、
//!    `fs_guard.validate_path` 拒绝或 canonical 结果逃出根（403）；
//! 5. [`serve::read_response`]：后台线程读文件，按扩展名给 MIME，`no-store` + `nosniff`，
//!    不加 CORS 头；Range 单段；不带 Range 时按 [`size_policy`]：HTML 页面与白名单外类型
//!    超 64 MiB、子资源超 512 MiB 时 413，响应头带具名错误码（[`codes`]）、正文写清原因；
//!    整块读取先从进程级在途字节预算（[`read_budget`]）预占，预算已满时 503。

mod codes;
mod constants;
mod mime;
#[cfg(feature = "gui")]
mod paths;
mod range;
mod read_budget;
mod serve;
#[cfg(feature = "gui")]
mod serve_resolve;
mod size_policy;

// 三组测试都借用图形版浏览器标签的测试守卫（`nav_tests::restricted_guard`）与标签 label 判定，
// 随它们只在图形版里编。
#[cfg(all(test, feature = "gui"))]
mod large_file_tests;
#[cfg(all(test, feature = "gui"))]
mod request_tests;
#[cfg(all(test, feature = "gui"))]
mod tests;

#[cfg(feature = "gui")]
pub(crate) use constants::{PREVIEW_HTTP_HOST, PREVIEW_SCHEME};
#[cfg(feature = "gui")]
pub(crate) use paths::{
    is_preview_url, preview_root_registered, preview_to_file_url, same_preview_resource,
    upgrade_file_url,
};
// HTML 脚本预览端口（`crate::html_preview`）与云盘预览协议（`cloud_open::preview`）复用这里的
// MIME、Range、大小上限与在途预算。
pub(crate) use range::PreviewLimits;
#[cfg(feature = "gui")]
pub(crate) use serve::read_response_with_policy;
pub(crate) use serve::{error_response, read_response, ResolvedFile};
#[cfg(feature = "gui")]
pub(crate) use size_policy::SubresourcePolicy;

#[cfg(feature = "gui")]
use crate::agent_browser::AGENT_BROWSER_TAB_PREFIX;
#[cfg(feature = "gui")]
use crate::ipc::constants::windows::BROWSER_TAB_PREFIX;
#[cfg(feature = "gui")]
use crate::state::AppState;
// tauri::http 就是重导出的 http crate，与 axum::http 同一份；纯终端宿主没有 tauri，统一经 axum 引。
#[cfg(feature = "gui")]
use axum::http::header::{ORIGIN, REFERER};
#[cfg(feature = "gui")]
use axum::http::{header::RANGE, Request};
#[cfg(feature = "gui")]
use axum::http::{HeaderMap, Method, StatusCode};
#[cfg(feature = "gui")]
use constants::LOG_TARGET;
#[cfg(feature = "gui")]
use constants::{ALLOWED_FETCH_SITES, PREVIEW_ORIGIN, SEC_FETCH_SITE};
#[cfg(feature = "gui")]
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};

/// 浏览器标签 label 里 generation 段的前缀字符（`browser-tab-g<gen>-<tab_id>`）。
#[cfg(feature = "gui")]
const GENERATION_MARK: char = 'g';
#[cfg(feature = "gui")]
const GENERATION_END: char = '-';

/// 只接受 GET / HEAD；`Ok(true)` 表示 HEAD（只回响应头）。
#[cfg(feature = "gui")]
pub(crate) fn check_method(method: &Method) -> Result<bool, StatusCode> {
    if *method == Method::GET {
        Ok(false)
    } else if *method == Method::HEAD {
        Ok(true)
    } else {
        Err(StatusCode::METHOD_NOT_ALLOWED)
    }
}

/// 只有用户浏览器标签（`browser-tab-g<gen>-<tab_id>`，`tab_id` 不以 `agent-` 开头）可用。
#[cfg(feature = "gui")]
pub(crate) fn label_may_use_preview(label: &str) -> bool {
    let Some(rest) = label.strip_prefix(BROWSER_TAB_PREFIX) else {
        return false;
    };
    let Some(rest) = rest.strip_prefix(GENERATION_MARK) else {
        return false;
    };
    let Some((generation, tab_id)) = rest.split_once(GENERATION_END) else {
        return false;
    };
    !generation.is_empty()
        && generation.bytes().all(|b| b.is_ascii_digit())
        && !tab_id.is_empty()
        && !tab_id.starts_with(AGENT_BROWSER_TAB_PREFIX)
}

#[cfg(feature = "gui")]
fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

#[cfg(feature = "gui")]
fn same_preview_origin(raw: &str) -> bool {
    raw == PREVIEW_ORIGIN
        || raw
            .strip_prefix(PREVIEW_ORIGIN)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// 请求来源判定。WebView2 是否把 `Sec-Fetch-Site` 交给 WebResourceRequested 未见官方
/// 文档，故缺失时退回 `Origin` / `Referer`：二者出现且不是预览 origin 即拒。
#[cfg(feature = "gui")]
pub(crate) fn request_site_allowed(headers: &HeaderMap) -> bool {
    if let Some(site) = header_str(headers, SEC_FETCH_SITE) {
        return ALLOWED_FETCH_SITES
            .iter()
            .any(|allowed| site.eq_ignore_ascii_case(allowed));
    }
    if let Some(origin) = header_str(headers, ORIGIN.as_str()) {
        if origin != PREVIEW_ORIGIN {
            return false;
        }
    }
    header_str(headers, REFERER.as_str()).is_none_or(same_preview_origin)
}

#[cfg(feature = "gui")]
fn reject(label: &str, status: StatusCode, reason: &'static str, responder: UriSchemeResponder) {
    tracing::warn!(
        target: LOG_TARGET,
        label = label, status = status.as_u16(), reason = reason,
        "preview request rejected"
    );
    responder.respond(serve::error_response(status));
}

/// 注册给 `tauri::Builder::register_asynchronous_uri_scheme_protocol` 的 handler。
#[cfg(feature = "gui")]
pub(crate) fn handle(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let label = ctx.webview_label();
    let head = match check_method(request.method()) {
        Ok(head) => head,
        Err(status) => return reject(label, status, "method", responder),
    };
    if !label_may_use_preview(label) {
        return reject(
            label,
            StatusCode::FORBIDDEN,
            "webview not allowed",
            responder,
        );
    }
    if !request_site_allowed(request.headers()) {
        return reject(
            label,
            StatusCode::FORBIDDEN,
            "cross-site request",
            responder,
        );
    }
    let Some(fs_guard) = ctx
        .app_handle()
        .try_state::<AppState>()
        .map(|s| s.fs_guard.clone())
    else {
        return reject(
            label,
            StatusCode::SERVICE_UNAVAILABLE,
            "state not ready",
            responder,
        );
    };
    let raw_path = request.uri().path().to_string();
    let range = header_str(request.headers(), RANGE.as_str()).map(str::to_string);
    crate::runtime::spawn_blocking(move || {
        let resolved = {
            let guard = fs_guard.blocking_read();
            serve_resolve::resolve_file(&guard, &raw_path)
        };
        let response = match resolved {
            Ok(file) => serve::read_response(
                &file,
                range.as_deref(),
                head,
                &range::PreviewLimits::default(),
            ),
            Err(status) => serve::error_response(status),
        };
        responder.respond(response);
    });
}
