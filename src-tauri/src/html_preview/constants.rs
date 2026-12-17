//! HTML 脚本预览端口的形状常量、会话上限与错误码。

use std::time::Duration;

/// 资产路径前缀；生成 iframe URL、注入桥脚本 `<script src>` 都只能拼它。
pub(crate) const HTML_PREVIEW_ASSET_PREFIX: &str = "/html-preview";
/// HTML 预览端口上**唯一**的路由。
pub(crate) const HTML_PREVIEW_ASSET_ROUTE: &str = "/html-preview/{token}/{*path}";

/// 注入的桥脚本在会话下的保留文件名（页面目录里同名文件会被它遮住）。
pub(crate) const BRIDGE_ASSET: &str = "__stabledge_preview_bridge.js";
/// 注入节点上的标记属性：冻结快照、注释层据此剔除宿主节点。
pub(crate) const INJECTED_ATTR: &str = "data-se-injected";

/// 会话令牌字节数（hex 后 64 字符）。
pub(crate) const TOKEN_BYTES: usize = 32;
/// 会话闲置多久作废；每次请求续期。iframe 被卸载时前端会主动关闭。
pub(crate) const SESSION_IDLE_TTL: Duration = Duration::from_secs(2 * 60 * 60);
/// 同时存在的会话上限；超出时淘汰最久没用的。
#[cfg(any(test, feature = "gui"))]
pub(crate) const MAX_SESSIONS: usize = 64;

/// 入口页面的扩展名（小写）。只有它们会被注入桥脚本。
pub(crate) const PAGE_EXTENSIONS: &[&str] = &["html", "htm"];

/// 会话目录里允许读的扩展名（小写）：页面、脚本、样式、数据、图片、字体、音视频、3D。
/// 刻意**不含** txt / md / csv / xml / pdf / docx / db / env / key 等：只要放行 CDN，页面
/// 就能把读到的内容拼进图片地址带出去，所以能读的只限前端资源。
pub(crate) const SERVED_EXTENSIONS: &[&str] = &[
    "html", "htm", "js", "mjs", "cjs", "css", "json", "map", "wasm", "svg", "png", "jpg", "jpeg",
    "gif", "webp", "avif", "bmp", "ico", "woff", "woff2", "ttf", "otf", "mp3", "wav", "ogg", "mp4",
    "webm", "gltf", "glb", "bin", "hdr", "ktx2",
];

/// 允许把预览页嵌进去的宿主源。预览页和主窗口不同源，`'self'` 只覆盖页面自己的子 frame。
#[cfg(debug_assertions)]
pub(crate) const FRAME_ANCESTORS: &str =
    "'self' http://tauri.localhost https://tauri.localhost tauri://localhost http://localhost:1430";
#[cfg(not(debug_assertions))]
pub(crate) const FRAME_ANCESTORS: &str =
    "'self' http://tauri.localhost https://tauri.localhost tauri://localhost";

/// 所有响应都带的权限策略：摄像头、麦克风、定位、剪贴板读、外设一律关掉。
/// iframe 本身也不给 `allow`，这里是第二道。
pub(crate) const PERMISSIONS_POLICY: &str = "camera=(), microphone=(), geolocation=(), \
clipboard-read=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), display-capture=()";

/// 日志 target。
pub(crate) const LOG_TARGET: &str = "stabledge::html_preview";

/// 预览端口还没绑好（Security Gateway 未就绪），可重试。
#[cfg(feature = "gui")]
pub const HTML_PREVIEW_UNAVAILABLE: &str = "HTML_PREVIEW_UNAVAILABLE";
/// 不是 `.html` / `.htm` 文件。
#[cfg(feature = "gui")]
pub const HTML_PREVIEW_NOT_HTML: &str = "HTML_PREVIEW_NOT_HTML";
/// 文件在受保护目录（应用自身数据等）或直接放在盘符根下，不开会话。
#[cfg(feature = "gui")]
pub const HTML_PREVIEW_PATH_DENIED: &str = "HTML_PREVIEW_PATH_DENIED";
