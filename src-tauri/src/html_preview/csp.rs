//! 按联网档位拼预览页的 Content-Security-Policy。
//!
//! 同一份 CSP 加在会话下的**所有**响应上，而不只是入口页：同目录里的 SVG、嵌套 HTML 被当成
//! 文档打开，或 JS 被当成 Worker 加载时，浏览器按它们各自的响应头执行 CSP，漏掉就能绕过档位。
//!
//! 三档共同的底线：
//! - 取资源、连接、嵌 frame 的指令里不出现 `http:`、`localhost`、`127.0.0.1:*`、`ipc:`；
//!   `'self'` 只是预览端口（端口上只有这一条路由，别的会话靠令牌隔开）；
//! - `form-action 'none'`、`object-src 'none'`、`base-uri 'self'`；
//! - `frame-ancestors` 只许宿主窗口与页面自己。

use super::constants::FRAME_ANCESTORS;
use super::session::HtmlPreviewNetwork;

/// 本目录（含页面自己生成的 data: / blob:）。
const LOCAL: &str = "'self' data: blob:";

pub(crate) fn content_security_policy(network: HtmlPreviewNetwork) -> String {
    let remote_assets = match network {
        HtmlPreviewNetwork::Offline => "",
        HtmlPreviewNetwork::Resources | HtmlPreviewNetwork::Full => " https:",
    };
    let remote_connect = match network {
        HtmlPreviewNetwork::Offline | HtmlPreviewNetwork::Resources => "",
        HtmlPreviewNetwork::Full => " https: wss:",
    };
    let remote_frames = match network {
        HtmlPreviewNetwork::Offline | HtmlPreviewNetwork::Resources => "",
        HtmlPreviewNetwork::Full => " https:",
    };
    [
        "default-src 'none'".to_string(),
        format!(
            "script-src {LOCAL} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'{remote_assets}"
        ),
        format!("style-src {LOCAL} 'unsafe-inline'{remote_assets}"),
        format!("img-src {LOCAL}{remote_assets}"),
        format!("font-src {LOCAL}{remote_assets}"),
        format!("media-src {LOCAL}{remote_assets}"),
        format!("connect-src {LOCAL}{remote_connect}"),
        "worker-src 'self' blob:".to_string(),
        format!("frame-src 'self'{remote_frames}"),
        "manifest-src 'self'".to_string(),
        "object-src 'none'".to_string(),
        "base-uri 'self'".to_string(),
        "form-action 'none'".to_string(),
        format!("frame-ancestors {FRAME_ANCESTORS}"),
    ]
    .join("; ")
}
