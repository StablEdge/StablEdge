//! 预览协议的扩展名 → MIME 表。
//!
//! ES module 在 Chromium 下要求 JavaScript MIME（`text/javascript`），否则整段脚本
//! 被拒；`fetch` 的 JSON / wasm 也依赖正确的 Content-Type（`instantiateStreaming`
//! 强制 `application/wasm`）。只收常见前端资源，其余按 octet-stream + nosniff 返回。

use super::constants::DEFAULT_MIME;
use std::path::Path;

const MIME_TABLE: &[(&str, &str)] = &[
    ("html", "text/html; charset=utf-8"),
    ("htm", "text/html; charset=utf-8"),
    ("xhtml", "application/xhtml+xml"),
    ("js", "text/javascript; charset=utf-8"),
    ("mjs", "text/javascript; charset=utf-8"),
    ("cjs", "text/javascript; charset=utf-8"),
    ("css", "text/css; charset=utf-8"),
    ("json", "application/json"),
    ("map", "application/json"),
    ("webmanifest", "application/manifest+json"),
    ("wasm", "application/wasm"),
    ("txt", "text/plain; charset=utf-8"),
    ("md", "text/markdown; charset=utf-8"),
    ("csv", "text/csv; charset=utf-8"),
    ("xml", "application/xml"),
    ("svg", "image/svg+xml"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("avif", "image/avif"),
    ("bmp", "image/bmp"),
    ("ico", "image/x-icon"),
    ("woff", "font/woff"),
    ("woff2", "font/woff2"),
    ("ttf", "font/ttf"),
    ("otf", "font/otf"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("ogg", "audio/ogg"),
    ("mp4", "video/mp4"),
    ("webm", "video/webm"),
    ("pdf", "application/pdf"),
    ("gltf", "model/gltf+json"),
    ("glb", "model/gltf-binary"),
    ("bin", "application/octet-stream"),
    // Radiance HDR 没有 IANA 登记类型，`image/vnd.radiance` 是常见约定；three.js 的
    // RGBELoader 按 ArrayBuffer 读取，不依赖这个值。
    ("hdr", "image/vnd.radiance"),
    ("ktx2", "image/ktx2"),
];

/// 按扩展名（大小写不敏感）查 MIME；无扩展名或未登记返回 [`DEFAULT_MIME`]。
pub(super) fn mime_for_path(path: &Path) -> &'static str {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return DEFAULT_MIME;
    };
    MIME_TABLE
        .iter()
        .find(|(known, _)| known.eq_ignore_ascii_case(ext))
        .map(|(_, mime)| *mime)
        .unwrap_or(DEFAULT_MIME)
}
