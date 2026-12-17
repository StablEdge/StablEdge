//! `stabledge-cloud-preview` 协议 handler：按 token 读 cloud-open 缓存里的文件。
//!
//! 依次判定，任一失败即拒（拒绝响应带 `x-stabledge-error: <code>`，正文一行英文原因）：
//! 1. 方法只能是 GET / HEAD（405 `CLOUD_PREVIEW_METHOD`）；
//! 2. 只服务工作区窗口 webview（主窗口与 0.4.7 多窗口的 `workspace-*`）：app 级协议会注册到
//!    所有 webview，浏览器标签、插件窗口、Agent 浏览器都不能借它读缓存（403 `CLOUD_PREVIEW_FORBIDDEN`）；
//! 3. 第一段必须是 32 位小写十六进制 token（400 `CLOUD_PREVIEW_BAD_TOKEN`）；
//! 4. token 不存在 / 已过期 / 账号已切换 / 文件已不在 / canonicalize 后不在缓存根下
//!    （404 `CLOUD_PREVIEW_NOT_FOUND`）；
//! 5. 读文件与 Range（单段、越界 416）、HEAD、在途字节预算直接复用
//!    `preview_protocol::read_response_with_policy`，整块上限放宽到 `MAX_FILE_BYTES`。
//!
//! 成功响应的 `Content-Type` 以 token 表里的媒体类型为准，`no-store` + `nosniff`，
//! 不加 CORS 头；CSP 只有 `frame-ancestors`（主窗口与预览不同源，要放行主窗口嵌 PDF）。

use super::super::{cache, MAX_FILE_BYTES};
use super::codes::{
    CLOUD_PREVIEW_BAD_TOKEN, CLOUD_PREVIEW_FORBIDDEN, CLOUD_PREVIEW_METHOD, CLOUD_PREVIEW_NOT_FOUND,
};
use super::constants::{
    CLOUD_PREVIEW_ERROR_HEADER, LOG_ROOT_ID, LOG_TARGET, PREVIEW_TOKEN_HEX_LEN,
};
use super::tokens::{global_table, lock_table, TokenTable};
use crate::commands::browser_tab::preview_protocol::{
    check_method, error_response, read_response_with_policy, PreviewLimits, ResolvedFile,
    SubresourcePolicy,
};
use crate::html_preview::constants::FRAME_ANCESTORS;
use crate::ipc::constants::windows::is_workspace_window;
use crate::security::path_norm::path_starts_with;
use crate::state::AppState;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
#[cfg(feature = "gui")]
use tauri::http::header::{CONTENT_SECURITY_POLICY, CONTENT_TYPE, RANGE};
#[cfg(feature = "gui")]
use tauri::http::{HeaderName, HeaderValue, Method, Request, Response, StatusCode};
#[cfg(feature = "gui")]
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};

/// 一次拒绝：状态码、具名错误码、一行英文原因（不回显 token 与路径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Refusal {
    pub status: StatusCode,
    pub code: &'static str,
    pub reason: &'static str,
}

pub(crate) const METHOD_NOT_ALLOWED: Refusal = Refusal {
    status: StatusCode::METHOD_NOT_ALLOWED,
    code: CLOUD_PREVIEW_METHOD,
    reason: "Only GET and HEAD are allowed.",
};
pub(crate) const FORBIDDEN: Refusal = Refusal {
    status: StatusCode::FORBIDDEN,
    code: CLOUD_PREVIEW_FORBIDDEN,
    reason: "Cloud preview is only served to workspace windows.",
};
pub(crate) const BAD_TOKEN: Refusal = Refusal {
    status: StatusCode::BAD_REQUEST,
    code: CLOUD_PREVIEW_BAD_TOKEN,
    reason: "The preview token is malformed.",
};
pub(crate) const NOT_FOUND: Refusal = Refusal {
    status: StatusCode::NOT_FOUND,
    code: CLOUD_PREVIEW_NOT_FOUND,
    reason: "The preview has expired or the file is no longer cached.",
};

/// 拒绝响应：复用预览协议的纯文本错误响应（`no-store` + `nosniff`），换上原因与错误码头。
pub(crate) fn refusal_response(refusal: &Refusal) -> Response<Vec<u8>> {
    let mut resp = error_response(refusal.status);
    *resp.body_mut() = refusal.reason.as_bytes().to_vec();
    resp.headers_mut().insert(
        HeaderName::from_static(CLOUD_PREVIEW_ERROR_HEADER),
        HeaderValue::from_static(refusal.code),
    );
    resp
}

fn deny(label: &str, refusal: &Refusal) -> Response<Vec<u8>> {
    tracing::warn!(
        target: LOG_TARGET,
        label = label, status = refusal.status.as_u16(), code = refusal.code,
        "cloud preview request rejected"
    );
    refusal_response(refusal)
}

fn is_token(raw: &str) -> bool {
    raw.len() == PREVIEW_TOKEN_HEX_LEN
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// 请求路径 `/<token>[/<文件名>]` → token；文件名段只给 PDF 查看器标题用，忽略。
pub(crate) fn token_of_path(path: &str) -> Option<&str> {
    let rest = path.strip_prefix('/')?;
    let token = rest.split('/').next().unwrap_or_default();
    is_token(token).then_some(token)
}

/// 前三条判定（不碰文件系统，在 handler 线程里做）：`Ok((head, token))`。
pub(crate) fn check_request(
    label: &str,
    method: &Method,
    path: &str,
) -> Result<(bool, String), Refusal> {
    let head = check_method(method).map_err(|_| METHOD_NOT_ALLOWED)?;
    if !is_workspace_window(label) {
        return Err(FORBIDDEN);
    }
    let token = token_of_path(path).ok_or(BAD_TOKEN)?;
    Ok((head, token.to_string()))
}

/// canonicalize 后仍是缓存根下的普通文件才放行（拦截文件被删、符号链接逃逸）。
fn file_in_cache(user_root: &Path, path: &Path) -> Option<PathBuf> {
    let file = std::fs::canonicalize(path).ok().filter(|p| p.is_file())?;
    let root = std::fs::canonicalize(cache::cache_root(user_root)).ok()?;
    path_starts_with(&file, &root).then_some(file)
}

/// 整块（不带 Range）上限放宽到下载上限：PDF 不在预览协议的子资源白名单里，两处都要给。
fn preview_limits() -> PreviewLimits {
    PreviewLimits {
        max_full_bytes: MAX_FILE_BYTES,
        ..PreviewLimits::default()
    }
}

fn preview_policy() -> SubresourcePolicy {
    SubresourcePolicy {
        max_full_bytes: MAX_FILE_BYTES,
        ..SubresourcePolicy::default()
    }
}

fn set_header(resp: &mut Response<Vec<u8>>, name: HeaderName, value: &str) {
    if let Ok(value) = HeaderValue::from_str(value) {
        resp.headers_mut().insert(name, value);
    }
}

/// 第 4、5 条判定与读文件（会碰文件系统，在 `spawn_blocking` 里调用；测试直接驱动）。
pub(crate) fn serve_token(
    table: &Mutex<TokenTable>,
    user_root: &Path,
    token: &str,
    range: Option<&str>,
    head: bool,
    now: Instant,
) -> Response<Vec<u8>> {
    let target = lock_table(table).resolve(token, user_root, now);
    let Some(target) = target else {
        return deny("-", &NOT_FOUND);
    };
    let Some(path) = file_in_cache(user_root, &target.path) else {
        return deny("-", &NOT_FOUND);
    };
    let file = ResolvedFile {
        root_id: LOG_ROOT_ID.to_string(),
        path,
    };
    let mut resp =
        read_response_with_policy(&file, range, head, &preview_limits(), &preview_policy());
    if resp.status().is_success() {
        set_header(&mut resp, CONTENT_TYPE, target.media_type);
        set_header(
            &mut resp,
            CONTENT_SECURITY_POLICY,
            &format!("frame-ancestors {FRAME_ANCESTORS}"),
        );
    }
    resp
}

/// 注册给 `tauri::Builder::register_asynchronous_uri_scheme_protocol` 的 handler。
pub(crate) fn handle(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let label = ctx.webview_label();
    let (head, token) = match check_request(label, request.method(), request.uri().path()) {
        Ok(checked) => checked,
        Err(refusal) => return responder.respond(deny(label, &refusal)),
    };
    let Some(user_root) = ctx
        .app_handle()
        .try_state::<AppState>()
        .map(|state| state.user_root())
    else {
        return responder.respond(deny(label, &NOT_FOUND));
    };
    let range = request
        .headers()
        .get(RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    crate::runtime::spawn_blocking(move || {
        let response = serve_token(
            global_table(),
            &user_root,
            &token,
            range.as_deref(),
            head,
            Instant::now(),
        );
        responder.respond(response);
    });
}
