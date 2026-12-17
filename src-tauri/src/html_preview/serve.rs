//! 预览请求 → HTTP 响应。同步、无 axum 运行时依赖，handler 在 `spawn_blocking` 里调用，测试直接驱动。
//!
//! 读文件复用浏览器标签预览协议（`preview_protocol`）的 MIME、Range、大小上限与在途字节预算；
//! 本模块只管：Host 校验 → 令牌 → 桥脚本 / 范围判定 → 入口页注入 → 统一安全响应头。

use super::constants::{BRIDGE_ASSET, LOG_TARGET, PERMISSIONS_POLICY};
use super::csp::content_security_policy;
use super::inject::inject_bridge;
use super::scope::{is_page, resolve_request};
use super::session::{HtmlPreviewNetwork, SessionStore};
use crate::commands::browser_tab::preview_protocol::{
    error_response, read_response, PreviewLimits, ResolvedFile,
};
use crate::security::FileSecurityGuard;
use axum::body::Body;
use axum::http::header::{
    CACHE_CONTROL, CONTENT_LENGTH, CONTENT_SECURITY_POLICY, CONTENT_TYPE, REFERRER_POLICY,
    X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderName, HeaderValue, Response, StatusCode};
use std::path::PathBuf;
use tokio::sync::RwLock;

/// 桥脚本正文（页面数据回传、滚动恢复、冻结快照）。
const BRIDGE_SCRIPT: &str = include_str!("bridge.js");
const BRIDGE_CONTENT_TYPE: &str = "text/javascript; charset=utf-8";
/// 日志里的 root 标识：不写目录名，只说明来自 HTML 预览端口。
const LOG_ROOT_ID: &str = "html-preview";
const PERMISSIONS_POLICY_HEADER: &str = "permissions-policy";
const CORP_HEADER: &str = "cross-origin-resource-policy";
const CORP_SAME_ORIGIN: &str = "same-origin";
const NO_REFERRER: &str = "no-referrer";

/// 一次预览请求里 handler 交进来的东西。
#[derive(Debug, Clone, Copy)]
pub(crate) struct PreviewRequest<'a> {
    pub token: &'a str,
    pub path: &'a str,
    pub host: Option<&'a str>,
    pub range: Option<&'a str>,
    pub head: bool,
}

/// 只认 `Host: 127.0.0.1:<预览端口>`：挡 DNS rebinding，也挡别的端口转发过来的请求。
pub(crate) fn host_allowed(host: Option<&str>, port: u16) -> bool {
    host.is_some_and(|host| host == format!("127.0.0.1:{port}"))
}

fn set(resp: &mut Response<Vec<u8>>, name: HeaderName, value: &str) {
    if let Ok(value) = HeaderValue::from_str(value) {
        resp.headers_mut().insert(name, value);
    }
}

/// 所有响应（含错误）统一加的安全头。令牌无效时调用方传最严的「不联网」档位。
fn harden(mut resp: Response<Vec<u8>>, csp: &str) -> Response<Body> {
    set(&mut resp, CONTENT_SECURITY_POLICY, csp);
    set(&mut resp, CACHE_CONTROL, "no-store");
    set(&mut resp, X_CONTENT_TYPE_OPTIONS, "nosniff");
    set(&mut resp, REFERRER_POLICY, NO_REFERRER);
    set(
        &mut resp,
        HeaderName::from_static(PERMISSIONS_POLICY_HEADER),
        PERMISSIONS_POLICY,
    );
    set(
        &mut resp,
        HeaderName::from_static(CORP_HEADER),
        CORP_SAME_ORIGIN,
    );
    // 不加任何 CORS 头：别的源读不到这里的响应。
    let (parts, body) = resp.into_parts();
    Response::from_parts(parts, Body::from(body))
}

fn deny(status: StatusCode, reason: &'static str, csp: &str) -> Response<Body> {
    tracing::warn!(
        target: LOG_TARGET,
        status = status.as_u16(), reason = reason,
        "html preview request rejected"
    );
    harden(error_response(status), csp)
}

fn bridge_response(head: bool) -> Response<Vec<u8>> {
    let body = if head {
        Vec::new()
    } else {
        BRIDGE_SCRIPT.as_bytes().to_vec()
    };
    let mut resp = Response::new(body);
    set(&mut resp, CONTENT_TYPE, BRIDGE_CONTENT_TYPE);
    resp
}

/// 读文件；入口页（`.html` / `.htm`）忽略 Range 整页读出并注入桥脚本。
fn file_response(token: &str, req: &PreviewRequest<'_>, path: PathBuf) -> Response<Vec<u8>> {
    let page = is_page(&path);
    let file = ResolvedFile {
        root_id: LOG_ROOT_ID.to_string(),
        path,
    };
    let range = if page { None } else { req.range };
    let mut resp = read_response(&file, range, req.head, &PreviewLimits::default());
    if page && !req.head && resp.status() == StatusCode::OK {
        let injected = inject_bridge(resp.body(), token);
        resp.headers_mut().remove(CONTENT_LENGTH);
        *resp.body_mut() = injected;
    }
    resp
}

/// 处理一次预览请求。`guard` 只在判定范围时短暂持读锁，读文件时已释放。
pub(crate) fn respond(
    store: &SessionStore,
    guard: &RwLock<FileSecurityGuard>,
    req: PreviewRequest<'_>,
) -> Response<Body> {
    let strictest = content_security_policy(HtmlPreviewNetwork::Offline);
    let Some(port) = store.port() else {
        return deny(
            StatusCode::SERVICE_UNAVAILABLE,
            "port not bound",
            &strictest,
        );
    };
    if !host_allowed(req.host, port) {
        return deny(StatusCode::MISDIRECTED_REQUEST, "host", &strictest);
    }
    let Some(session) = store.get(req.token) else {
        return deny(StatusCode::NOT_FOUND, "unknown token", &strictest);
    };
    let csp = content_security_policy(session.network);
    if req.path == BRIDGE_ASSET {
        return harden(bridge_response(req.head), &csp);
    }
    let resolved = {
        let guard = guard.blocking_read();
        resolve_request(&guard, &session, req.path)
    };
    match resolved {
        Ok(path) => harden(file_response(req.token, &req, path), &csp),
        Err(status) => deny(status, "out of scope", &csp),
    }
}
