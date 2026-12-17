//! Workspace 资产响应：静态 blob 媒体类型白名单、宿主资源（bridge SDK、主题样式表）、
//! HTML 注入与安全响应头。

use axum::{
    body::Body,
    http::{header, HeaderValue, Response, StatusCode},
};

use super::PLUGIN_CSP;
use crate::security::server::SecurityState;

pub(super) fn static_blob_content_type(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image/png" => Some("image/png"),
        "image/jpeg" => Some("image/jpeg"),
        "image/gif" => Some("image/gif"),
        "image/webp" => Some("image/webp"),
        "image/avif" => Some("image/avif"),
        "image/bmp" => Some("image/bmp"),
        "audio/wav" => Some("audio/wav"),
        "audio/mpeg" => Some("audio/mpeg"),
        "audio/flac" => Some("audio/flac"),
        "audio/ogg" => Some("audio/ogg"),
        "audio/mp4" => Some("audio/mp4"),
        "application/pdf" => Some("application/pdf"),
        "application/zip" => Some("application/zip"),
        "application/gzip" => Some("application/gzip"),
        "application/json" => Some("application/json; charset=utf-8"),
        "text/plain" => Some("text/plain; charset=utf-8"),
        "text/markdown" => Some("text/markdown; charset=utf-8"),
        "text/csv" => Some("text/csv; charset=utf-8"),
        _ => None,
    }
}

/// 注入的 bridge SDK 路径；插件 UI 端口上与插件资产同一路由。
pub(super) const BRIDGE_SCRIPT_ASSET: &str = "__stabledge_bridge.js";
/// 主题样式表路径，真相源是 workspace-bridge registry 的 `hostAssets`（经 codegen）。
pub(super) const THEME_STYLESHEET_ASSET: &str = crate::plugin::generated_theme::STYLESHEET_ASSET;
pub(super) const THEME_STYLESHEET_CONTENT_TYPE: &str = "text/css; charset=utf-8";
const BRIDGE_SCRIPT_CONTENT_TYPE: &str = "text/javascript; charset=utf-8";
const HEAD_CLOSE_TAG: &str = "</head>";

/// 宿主自带资源（与插件资产同一路由、同一 token）：命中返回 `Some`，否则交给插件资产分支。
/// token 无效一律 401，与 bridge 脚本原有口径一致。
pub(super) fn host_asset_response(
    state: &SecurityState,
    token: &str,
    path: &str,
) -> Option<Result<Response<Body>, StatusCode>> {
    let unauthorized = |_| StatusCode::UNAUTHORIZED;
    if path == THEME_STYLESHEET_ASSET {
        let bytes = state.plugin_workspace.theme_stylesheet(token);
        return Some(bytes.map(theme_stylesheet_response).map_err(unauthorized));
    }
    if path == BRIDGE_SCRIPT_ASSET {
        let bytes = state.plugin_workspace.bridge_script(token);
        let respond = |bytes| asset_response(bytes, BRIDGE_SCRIPT_CONTENT_TYPE, false);
        return Some(bytes.map(respond).map_err(unauthorized));
    }
    None
}

/// 在 `</head>` 前插入宿主资源：先主题样式表（`host_theme` 为真时），再 bridge 脚本。
/// 样式表在插件自己的 `<link>` 之后、也处在 `@layer` 里，插件样式总能覆盖它。
pub(super) fn inject_bridge(
    bytes: Vec<u8>,
    token: &str,
    host_theme: bool,
) -> Result<Vec<u8>, StatusCode> {
    let html = String::from_utf8(bytes).map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)?;
    let prefix = crate::security::server::PLUGIN_UI_ASSET_PREFIX;
    let stylesheet = if host_theme {
        format!(r#"<link rel="stylesheet" href="{prefix}/{token}/{THEME_STYLESHEET_ASSET}">"#)
    } else {
        String::new()
    };
    let script = format!(r#"<script src="{prefix}/{token}/{BRIDGE_SCRIPT_ASSET}"></script>"#);
    let injected = format!("{stylesheet}{script}");
    let output = if let Some(index) = html.to_ascii_lowercase().find(HEAD_CLOSE_TAG) {
        format!("{}{}{}", &html[..index], injected, &html[index..])
    } else {
        format!("{injected}{html}")
    };
    Ok(output.into_bytes())
}

/// 主题样式表响应：嵌入的生成物，`text/css`，与其它资产同一组安全响应头。
pub(super) fn theme_stylesheet_response(bytes: &'static [u8]) -> Response<Body> {
    asset_response(bytes.to_vec(), THEME_STYLESHEET_CONTENT_TYPE, false)
}

pub(super) fn asset_response(
    bytes: Vec<u8>,
    content_type: &'static str,
    is_html: bool,
) -> Response<Body> {
    let mut response = Response::new(Body::from(bytes));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, max-age=0"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    // sandbox iframe has an opaque `null` origin; wildcard is safe here because
    // the unguessable session token remains the resource capability.
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    if is_html {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(PLUGIN_CSP),
        );
    }
    response
}

#[cfg(test)]
#[path = "asset_text_tests.rs"]
mod text_tests;
