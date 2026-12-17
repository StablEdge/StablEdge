//! `stabledge-cloud-preview` 协议常量。跨平台差异只在 URL 形态：WebView2 不支持非标准 scheme
//! 的导航，wry 把 `<scheme>://localhost/` 改写成 `http://<scheme>.localhost/`
//! （同 `browser_tab::preview_protocol::constants`）。

use std::time::Duration;

/// 注册给 Tauri 的自定义协议名（macOS / Linux 页面上直接可见的 scheme）。
pub(crate) const CLOUD_PREVIEW_SCHEME: &str = "stabledge-cloud-preview";

/// 页面里看到的预览 origin；预览 URL = `<origin>/<token>/<文件名百分号编码>`。
/// `tauri.conf.json` 的 `frame-src` / `media-src` 放行的就是这两个值。
#[cfg(windows)]
pub(crate) const CLOUD_PREVIEW_ORIGIN: &str = "http://stabledge-cloud-preview.localhost";
#[cfg(not(windows))]
pub(crate) const CLOUD_PREVIEW_ORIGIN: &str = "stabledge-cloud-preview://localhost";

/// token 的长度：`Uuid::new_v4().simple()`，32 位小写十六进制。
pub(crate) const PREVIEW_TOKEN_HEX_LEN: usize = 32;

/// token 闲置多久作废；每次命中都续期（滑动过期）。
pub(crate) const PREVIEW_IDLE_TTL: Duration = Duration::from_secs(10 * 60);

/// 同时存活的 token 上限；超出时按最近使用时间淘汰最旧的。
pub(crate) const MAX_PREVIEW_TOKENS: usize = 16;

/// 允许经协议读取的媒体类型前缀（来自 `crate::media_types`）。HTML、SVG 这类能在
/// 预览 origin 下执行脚本的类型一律不放行。
pub(crate) const PREVIEW_MEDIA_PREFIXES: &[&str] = &["application/pdf", "video/", "audio/"];

/// 拒绝响应里携带具名错误码（`codes.rs`）的响应头（登记见 `docs/error-codes.md` §12）。
pub(crate) const CLOUD_PREVIEW_ERROR_HEADER: &str = "x-stabledge-error";

/// 日志 target。
pub(crate) const LOG_TARGET: &str = "stabledge::cloud_preview";

/// 交给 `preview_protocol::read_response_with_policy` 的日志标识：不写目录名与文件名。
pub(crate) const LOG_ROOT_ID: &str = "cloud-preview";
