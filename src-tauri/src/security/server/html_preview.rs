//! HTML 脚本预览端口的 Router 装配（隔离理由见 [`crate::html_preview`] 模块头）。
//!
//! 该端口的路由表只有 [`HTML_PREVIEW_ASSET_ROUTE`] 一条。往这里加任何 `/secure/*`
//! 业务路由都等于把它暴露给预览页 JS，禁止。

use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, Method, Response},
    routing::get,
    Router,
};

use tokio::net::TcpListener;

use super::SecurityState;
use crate::html_preview::constants::HTML_PREVIEW_ASSET_ROUTE;
use crate::html_preview::serve::{respond, PreviewRequest};

/// 登记预览端口（`html_preview_session_open` 据此拼 iframe URL，登记前命令返回可重试的
/// `HTML_PREVIEW_UNAVAILABLE`）并开始服务。由 `start_inner` 在三个端口都绑成功后调用。
pub(super) async fn serve(listener: TcpListener, state: SecurityState) -> std::io::Result<()> {
    let port = listener.local_addr()?.port();
    crate::html_preview::sessions().set_port(port);
    tracing::info!("HTML preview on 127.0.0.1:{port}");
    axum::serve(listener, build_html_preview_router(state)).await
}

/// HTML 预览端口的路由表：只有资产一条。`get` 同时接 HEAD（axum 自动去掉响应体）。
fn build_html_preview_router(state: SecurityState) -> Router {
    Router::new()
        .route(HTML_PREVIEW_ASSET_ROUTE, get(html_preview_asset))
        .with_state(state)
}

fn header_string(headers: &HeaderMap, name: header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
}

async fn html_preview_asset(
    State(state): State<SecurityState>,
    Path((token, path)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> Response<Body> {
    let host = header_string(&headers, header::HOST);
    let range = header_string(&headers, header::RANGE);
    let head = method == Method::HEAD;
    let fs_guard = state.fs_guard.clone();
    tokio::task::spawn_blocking(move || {
        respond(
            crate::html_preview::sessions(),
            &fs_guard,
            PreviewRequest {
                token: &token,
                path: &path,
                host: host.as_deref(),
                range: range.as_deref(),
                head,
            },
        )
    })
    .await
    .unwrap_or_else(|_| {
        let mut resp = Response::new(Body::empty());
        *resp.status_mut() = axum::http::StatusCode::INTERNAL_SERVER_ERROR;
        resp
    })
}

#[cfg(test)]
mod tests {
    use crate::html_preview::constants::{HTML_PREVIEW_ASSET_PREFIX, HTML_PREVIEW_ASSET_ROUTE};

    /// 路由模板与 URL 拼接前缀必须同源；否则 iframe 会指向一个不存在的路径。
    #[test]
    fn html_preview_route_is_prefix_plus_token_and_path() {
        assert_eq!(
            HTML_PREVIEW_ASSET_ROUTE,
            format!("{HTML_PREVIEW_ASSET_PREFIX}/{{token}}/{{*path}}")
        );
    }

    /// 端口上只能有一条路由：多一条 `.route(` 就可能把业务接口暴露给页面 JS。
    #[test]
    fn html_preview_router_has_exactly_one_route() {
        let source = include_str!("html_preview.rs");
        let start = source
            .find("fn build_html_preview_router(")
            .expect("router fn present");
        let body = &source[start..];
        let body = &body[..body.find("\n}\n").expect("router fn end")];
        assert_eq!(body.matches(".route(").count(), 1);
    }
}
