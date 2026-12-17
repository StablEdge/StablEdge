//! 插件 iframe 资产端口的形状常量。
//!
//! 插件 iframe 的 origin 是 `http://127.0.0.1:{port}`。主端口全部路由（含 `/secure/*`）都验
//! token（见 [`super`] 模块头"安全模型"），独立端口是纵深防御、不是唯一屏障：若插件
//! UI 与 sidecar 路由表同端口，iframe CSP 一旦放行 `connect-src 'self'`，插件 JS
//! 就能直接 POST `/secure/shell/execute` 等路由。因此插件 UI 必须落在独立端口，
//! 该端口的路由表只有 [`PLUGIN_UI_ASSET_ROUTE`]（装配见 [`build_plugin_ui_router`]）。

use axum::{
    extract::Request,
    http::{header, HeaderValue},
    middleware::{self, Next},
    response::Response,
    routing::get,
    Router,
};

use super::{routes, SecurityState};

/// 三个端口都只绑本机回环。
const LOOPBACK_HOST: &str = "127.0.0.1";

/// Security Gateway 占用的三个 loopback 端口，两两不同。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GatewayPorts {
    /// sidecar / 前端访问的主路由表。
    pub gateway: u16,
    /// 插件 iframe 资产（HTML / bridge / blob）。
    pub plugin_ui: u16,
    /// HTML 脚本预览 iframe（见 [`crate::html_preview`]）。与插件 UI 分开：预览页跑的是
    /// 任意本地 HTML，不能和插件同源。
    pub html_preview: u16,
}

/// 在 `127.0.0.1:<port>` 上绑一个 listener（[`GatewayPorts`] 的三个端口都走这里）。
pub(super) async fn bind_loopback(port: u16) -> std::io::Result<tokio::net::TcpListener> {
    tokio::net::TcpListener::bind(format!("{LOOPBACK_HOST}:{port}")).await
}

/// plugin UI 端口的源，就是这个端口上的 `'self'`。
fn plugin_ui_origin(port: u16) -> String {
    format!("http://{LOOPBACK_HOST}:{port}")
}

/// 在 CSP 的每个 `'self'` 旁边写明本端口的源。插件 iframe 是不带 `allow-same-origin` 的
/// sandbox，文档源是 `null`：Chromium（WebView2）按 CSP3 把 `'self'` 对到资产所在地址，
/// WebKitGTK（0.4.6-2 实测 2.52.6）不对，插件自己的 JS、CSS 全被拒。写明以后两边一样，
/// 放行范围也没变：还是只有本端口，而本端口只有资产一条路由。
pub(super) fn csp_with_origin(csp: &str, port: u16) -> String {
    csp.replace("'self'", &format!("'self' {}", plugin_ui_origin(port)))
}

/// 本端口发出的响应带 CSP 时，换成 [`csp_with_origin`] 写明源的版本。
fn spell_out_self(mut response: Response, port: u16) -> Response {
    let headers = response.headers_mut();
    let explicit = headers
        .get(header::CONTENT_SECURITY_POLICY)
        .and_then(|value| value.to_str().ok())
        .map(|csp| csp_with_origin(csp, port));
    if let Some(value) = explicit.and_then(|csp| HeaderValue::from_str(&csp).ok()) {
        headers.insert(header::CONTENT_SECURITY_POLICY, value);
    }
    response
}

/// 插件 iframe 资产路径前缀；`plugin/workspace*.rs` 生成 iframe URL、
/// `routes::plugin_workspace` 注入 bridge `<script src>` 都只能拼它。
pub const PLUGIN_UI_ASSET_PREFIX: &str = "/secure/plugin-ui";
/// 插件 iframe 资产路由，是 plugin UI 端口上**唯一**的路由。
pub const PLUGIN_UI_ASSET_ROUTE: &str = "/secure/plugin-ui/{token}/{*path}";

/// plugin UI 端口的路由表：只有 iframe 资产一条（见 [`GatewayPorts`]）。
/// 往这里加任何 `/secure/*` 业务路由都等于把它暴露给插件 JS，禁止。
/// `port` 是这张表要绑的端口，用来在 CSP 里写明源（[`csp_with_origin`]）。
pub(super) fn build_plugin_ui_router(state: SecurityState, port: u16) -> Router {
    Router::new()
        .route(
            PLUGIN_UI_ASSET_ROUTE,
            get(routes::plugin_workspace::plugin_workspace_asset),
        )
        .layer(middleware::from_fn(move |req: Request, next: Next| async move {
            spell_out_self(next.run(req).await, port)
        }))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 路由模板与 URL 拼接前缀必须同源；否则 iframe 会指向一个不存在的路径。
    #[test]
    fn plugin_ui_route_is_prefix_plus_token_and_path() {
        assert_eq!(
            PLUGIN_UI_ASSET_ROUTE,
            format!("{PLUGIN_UI_ASSET_PREFIX}/{{token}}/{{*path}}")
        );
    }
}
