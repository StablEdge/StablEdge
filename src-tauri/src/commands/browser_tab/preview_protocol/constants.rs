//! `stabledge-preview` 协议常量。跨平台差异只在 URL 形态：WebView2 不支持非标准
//! scheme 的导航，wry 把 `<scheme>://localhost/` 改写成 `http://<scheme>.localhost/`。

/// 注册给 Tauri 的自定义协议名（macOS 页面上直接可见的 scheme）。
#[cfg(feature = "gui")]
pub(crate) const PREVIEW_SCHEME: &str = "stabledge-preview";

/// Windows 下 wry 改写后的预览 host（favicon 等按 host 排除时用，两平台都定义）。
#[cfg(feature = "gui")]
pub(crate) const PREVIEW_HTTP_HOST: &str = "stabledge-preview.localhost";

/// 页面里看到的预览 URL scheme。
#[cfg(all(windows, feature = "gui"))]
pub(crate) const PREVIEW_URL_SCHEME: &str = "http";
#[cfg(all(not(windows), feature = "gui"))]
pub(crate) const PREVIEW_URL_SCHEME: &str = PREVIEW_SCHEME;

/// 页面里看到的预览 URL host。
#[cfg(all(windows, feature = "gui"))]
pub(crate) const PREVIEW_URL_HOST: &str = PREVIEW_HTTP_HOST;
#[cfg(all(not(windows), feature = "gui"))]
pub(crate) const PREVIEW_URL_HOST: &str = "localhost";

/// 预览页的 origin（与 `Origin` / `Referer` 请求头比对）。
#[cfg(all(windows, feature = "gui"))]
pub(crate) const PREVIEW_ORIGIN: &str = "http://stabledge-preview.localhost";
#[cfg(all(not(windows), feature = "gui"))]
pub(crate) const PREVIEW_ORIGIN: &str = "stabledge-preview://localhost";

/// Windows `canonicalize()` 产生的 verbatim 前缀；root-id 规范化时去掉。
#[cfg(feature = "gui")]
pub(crate) const VERBATIM_PREFIX: &str = r"\\?\";

/// root-id 取 SHA-256(规范化根路径) hex 的前多少个字符。
#[cfg(feature = "gui")]
pub(crate) const ROOT_ID_HEX_LEN: usize = 16;

/// 目录请求时返回的默认文档。
#[cfg(feature = "gui")]
pub(super) const DIRECTORY_INDEX_FILE: &str = "index.html";

/// 1 MiB，上限与块大小的换算单位。
pub(super) const MIB: u64 = 1024 * 1024;

/// 无 Range 时允许整块返回的最大文件（64 MiB）：管 HTML 页面本身与子资源白名单外的类型，
/// 超出返回 413，大文件请用 Range。
pub(super) const MAX_FULL_RESPONSE_BYTES: u64 = 64 * MIB;

/// 子资源白名单（[`PREVIEW_SUBRESOURCE_EXTENSIONS`]）不带 Range 时整块返回的上限（512 MiB）。
/// three.js 的 `FileLoader` 不发 Range，模型 / 纹理必须整块拿到；自定义协议的响应体只能
/// 一次性交给 WebView（Windows 下 wry 还会再拷一份），这个上限防止把内存打爆。
pub(super) const PREVIEW_SUBRESOURCE_MAX_BYTES: u64 = 512 * MIB;

/// 进程级「整块读取在途字节」预算（1 GiB）：所有正在整块读入、尚未交给 WebView 的响应体
/// 合计不超过它，超出返回 503 `PREVIEW_READ_BUFFER_UNAVAILABLE`。取 2 × [`PREVIEW_SUBRESOURCE_MAX_BYTES`]：
/// 一个上限大小的子资源单独请求一定放得下，另有同样大小的一份或许多小文件也能同时在途；
/// 再大就会让多个并发大请求把宿主内存打爆（Windows 下 wry 还会再拷一份，峰值约为预算的 2 倍）。
pub(super) const PREVIEW_INFLIGHT_READ_BUDGET_BYTES: u64 = 2 * PREVIEW_SUBRESOURCE_MAX_BYTES;

/// 整块读取大文件时每次 `read` 的块大小（1 MiB）。
pub(super) const PREVIEW_READ_CHUNK_BYTES: u64 = MIB;

/// 页面引用的子资源扩展名（小写）：脚本 / 模块 / wasm / 数据 / 样式 / 图片 / 字体 / 音视频 /
/// 3D 模型与纹理。这些类型不受 [`MAX_FULL_RESPONSE_BYTES`] 约束，改受
/// [`PREVIEW_SUBRESOURCE_MAX_BYTES`] 约束。
pub(super) const PREVIEW_SUBRESOURCE_EXTENSIONS: &[&str] = &[
    "js", "mjs", "cjs", "wasm", "json", "map", "css", "svg", "png", "jpg", "jpeg", "gif", "webp",
    "avif", "bmp", "ico", "woff", "woff2", "ttf", "otf", "mp3", "wav", "ogg", "mp4", "webm",
    "gltf", "glb", "bin", "hdr", "ktx2",
];

/// HTML 页面本身的扩展名（小写）：始终受 [`MAX_FULL_RESPONSE_BYTES`] 约束。
pub(super) const PREVIEW_PAGE_EXTENSIONS: &[&str] = &["html", "htm", "xhtml"];

/// 预览协议错误响应里携带具名错误码（`codes.rs`）的响应头（登记见 `docs/error-codes.md` §29）。
pub(super) const PREVIEW_ERROR_CODE_HEADER: &str = "x-stabledge-preview-error";

// 具名错误码见同目录 `codes.rs`。

/// 单次 Range 响应最多返回的字节数（8 MiB），超出部分截短，由客户端续取。
pub(super) const MAX_RANGE_CHUNK_BYTES: u64 = 8 * 1024 * 1024;

/// `Sec-Fetch-Site` 请求头名（`http::header` 没有预置常量）。
#[cfg(feature = "gui")]
pub(super) const SEC_FETCH_SITE: &str = "sec-fetch-site";

/// 允许的 `Sec-Fetch-Site` 取值：同源子资源与用户 / 宿主发起的顶层导航。
#[cfg(feature = "gui")]
pub(super) const ALLOWED_FETCH_SITES: &[&str] = &["same-origin", "none"];

/// Range 请求头的单位前缀。
pub(super) const RANGE_UNIT_PREFIX: &str = "bytes=";

/// `Accept-Ranges` 取值。
pub(super) const ACCEPT_RANGES_BYTES: &str = "bytes";

/// 响应不缓存：本地文件随时被编辑，预览必须总是读最新内容。
pub(super) const CACHE_CONTROL_NO_STORE: &str = "no-store";

/// 只允许预览页互相嵌套，远端页面不能把本地预览嵌进自己的 iframe。
pub(super) const CSP_FRAME_ANCESTORS_SELF: &str = "frame-ancestors 'self'";

/// `X-Content-Type-Options` 取值。
pub(super) const NOSNIFF: &str = "nosniff";

/// 未知扩展名的兜底 MIME。
pub(super) const DEFAULT_MIME: &str = "application/octet-stream";

/// 错误响应正文的 MIME。
pub(super) const ERROR_BODY_MIME: &str = "text/plain; charset=utf-8";

/// 日志 target。
pub(super) const LOG_TARGET: &str = "stabledge::browser_preview";
