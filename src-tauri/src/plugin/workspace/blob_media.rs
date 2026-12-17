//! Blob 的类型判定：允许集与内容校验。
//!
//! 宿主会用这里判定出的类型作为回吐时的 Content-Type，所以「声明什么」不算数，
//! 「字节是什么」才算数——图片/音频走魔数，JSON/文本（txt、md、csv）走 UTF-8（及 JSON 解析）。

/// 字节会由宿主以该 Content-Type 从插件同源回吐。SVG 能执行脚本，收了就等于
/// 把 XSS 通道还给插件，因此不在集合内；集合必须与 workspace-bridge.schema.json
/// 的 `blobMediaType` 保持一致。
pub(super) const ALLOWED_MEDIA_TYPES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/bmp",
    "audio/wav",
    "audio/mpeg",
    "audio/flac",
    "audio/ogg",
    "audio/mp4",
    "application/pdf",
    "application/zip",
    "application/gzip",
    MEDIA_TYPE_JSON,
    MEDIA_TYPE_TEXT_PLAIN,
    MEDIA_TYPE_TEXT_MARKDOWN,
    MEDIA_TYPE_TEXT_CSV,
];

const MEDIA_TYPE_JSON: &str = "application/json";
const MEDIA_TYPE_TEXT_PLAIN: &str = "text/plain";
const MEDIA_TYPE_TEXT_MARKDOWN: &str = "text/markdown";
const MEDIA_TYPE_TEXT_CSV: &str = "text/csv";
/// 只要求合法 UTF-8 的文本类型。以这些类型回吐不可执行。
const UTF8_TEXT_MEDIA_TYPES: &[&str] = &[
    MEDIA_TYPE_TEXT_PLAIN,
    MEDIA_TYPE_TEXT_MARKDOWN,
    MEDIA_TYPE_TEXT_CSV,
];

/// Host 对话框打开文件时允许的扩展名（小写、无点）→ 声明媒体类型。
/// 图片/音频最终仍以魔数为准；json/txt/md/csv 以内容校验为准。
pub(super) fn media_type_for_extension(extension: &str) -> Option<&'static str> {
    match extension {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        "wav" => Some("audio/wav"),
        "mp3" => Some("audio/mpeg"),
        "flac" => Some("audio/flac"),
        "ogg" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        "pdf" => Some("application/pdf"),
        "zip" => Some("application/zip"),
        "gz" | "gzip" => Some("application/gzip"),
        "json" => Some(MEDIA_TYPE_JSON),
        "txt" => Some(MEDIA_TYPE_TEXT_PLAIN),
        "md" | "markdown" => Some(MEDIA_TYPE_TEXT_MARKDOWN),
        "csv" => Some(MEDIA_TYPE_TEXT_CSV),
        _ => None,
    }
}

/// 解析最终媒体类型。
///
/// 声明为 json / 文本且内容校验通过时按声明走：`BM`、`ID3`、`%PDF-`、`PK..`、`OggS` 等魔数都是
/// 可打印 ASCII，文本碰巧以它们开头时，先走魔数会被判成二进制、再因与声明不符被拒。以文本类型
/// 回吐不可执行，按声明放行没有伪装风险；真正的图片 / 音频字节几乎不可能是合法 UTF-8，
/// 会落到下面的魔数判定。其余情形优先魔数（防伪装），魔数不认得就拒绝。
pub(super) fn resolve_media_type(bytes: &[u8], declared: Option<&str>) -> Option<&'static str> {
    if let Some(text) = declared.and_then(validated_text_media_type(bytes)) {
        return Some(text);
    }
    sniff_media_type(bytes)
}

/// 声明是文本类型且字节通过对应校验时返回该类型。
fn validated_text_media_type(bytes: &[u8]) -> impl Fn(&str) -> Option<&'static str> + '_ {
    move |declared| {
        if declared == MEDIA_TYPE_JSON {
            return validate_json_bytes(bytes).then_some(MEDIA_TYPE_JSON);
        }
        UTF8_TEXT_MEDIA_TYPES
            .iter()
            .find(|known| **known == declared)
            .copied()
            .filter(|_| validate_utf8_text(bytes))
    }
}

/// 按魔数判定真实类型。返回 `None` 表示不是我们认得的图片/音频格式。
pub(super) fn sniff_media_type(bytes: &[u8]) -> Option<&'static str> {
    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.starts_with(PNG) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && &bytes[8..12] == b"avif" {
        return Some("image/avif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE" {
        return Some("audio/wav");
    }
    if bytes.starts_with(b"ID3") || is_mpeg_frame_header(bytes) {
        return Some("audio/mpeg");
    }
    if bytes.starts_with(b"fLaC") {
        return Some("audio/flac");
    }
    if bytes.starts_with(b"OggS") {
        return Some("audio/ogg");
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && matches!(&bytes[8..12], b"M4A " | b"M4B " | b"isom" | b"mp42")
    {
        return Some("audio/mp4");
    }
    if bytes.starts_with(b"%PDF-") {
        return Some("application/pdf");
    }
    if bytes.starts_with(b"PK\x03\x04")
        || bytes.starts_with(b"PK\x05\x06")
        || bytes.starts_with(b"PK\x07\x08")
    {
        return Some("application/zip");
    }
    if bytes.starts_with(&[0x1f, 0x8b]) {
        return Some("application/gzip");
    }
    None
}

/// 无 ID3 的 MP3 只能靠帧头识别。只看 11 位同步字会把 `FF FE`（UTF-16 BOM）等任意
/// 二进制当成音频放进白名单，所以要求完整的 4 字节帧头且版本 / 层 / 码率 / 采样率都不是保留值；
/// free 码率（码率位全 0）也拒绝——否则 `FF FE 00 00` 这类 BOM + NUL 的字节仍会被当成音频。
fn is_mpeg_frame_header(bytes: &[u8]) -> bool {
    const VERSION_RESERVED: u8 = 0b01;
    const LAYER_RESERVED: u8 = 0b00;
    const BITRATE_FREE: u8 = 0b0000;
    const BITRATE_BAD: u8 = 0b1111;
    const SAMPLE_RATE_RESERVED: u8 = 0b11;
    let Some(header) = bytes.get(..4) else {
        return false;
    };
    if header[0] != 0xff || header[1] & 0xe0 != 0xe0 {
        return false;
    }
    let version = (header[1] >> 3) & 0b11;
    let layer = (header[1] >> 1) & 0b11;
    let bitrate = header[2] >> 4;
    let sample_rate = (header[2] >> 2) & 0b11;
    version != VERSION_RESERVED
        && layer != LAYER_RESERVED
        && bitrate != BITRATE_FREE
        && bitrate != BITRATE_BAD
        && sample_rate != SAMPLE_RATE_RESERVED
}

fn validate_utf8_text(bytes: &[u8]) -> bool {
    !bytes.is_empty() && std::str::from_utf8(bytes).is_ok()
}

fn validate_json_bytes(bytes: &[u8]) -> bool {
    if !validate_utf8_text(bytes) {
        return false;
    }
    serde_json::from_slice::<serde_json::Value>(bytes).is_ok()
}

#[cfg(test)]
#[path = "blob_media_text_tests.rs"]
mod text_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn png() -> Vec<u8> {
        let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        bytes.extend_from_slice(&[0u8; 16]);
        bytes
    }

    #[test]
    fn allowed_media_types_exclude_scriptable_formats() {
        assert!(!ALLOWED_MEDIA_TYPES.contains(&"image/svg+xml"));
        assert!(!ALLOWED_MEDIA_TYPES.contains(&"text/html"));
        assert!(ALLOWED_MEDIA_TYPES.contains(&"application/json"));
        assert!(ALLOWED_MEDIA_TYPES.contains(&"text/plain"));
    }

    #[test]
    fn sniffing_recognizes_every_binary_allowed_type() {
        assert_eq!(sniff_media_type(&png()), Some("image/png"));
        assert_eq!(
            sniff_media_type(&[0xff, 0xd8, 0xff, 0xe0]),
            Some("image/jpeg")
        );
        assert_eq!(sniff_media_type(b"GIF89a....."), Some("image/gif"));
        assert_eq!(sniff_media_type(b"BM______"), Some("image/bmp"));
        assert_eq!(sniff_media_type(b"RIFF____WEBPVP8 "), Some("image/webp"));
        assert_eq!(sniff_media_type(b"____ftypavif...."), Some("image/avif"));
        assert_eq!(sniff_media_type(b"RIFF____WAVEfmt "), Some("audio/wav"));
        assert_eq!(sniff_media_type(b"ID3audio"), Some("audio/mpeg"));
        assert_eq!(
            sniff_media_type(&[0xff, 0xfb, 0x90, 0x64]),
            Some("audio/mpeg")
        );
        assert_eq!(sniff_media_type(b"fLaCdata"), Some("audio/flac"));
        assert_eq!(sniff_media_type(b"OggSdata"), Some("audio/ogg"));
        assert_eq!(sniff_media_type(b"____ftypM4A ...."), Some("audio/mp4"));
        assert_eq!(sniff_media_type(b"%PDF-1.7\n"), Some("application/pdf"));
        assert_eq!(sniff_media_type(b"PK\x03\x04data"), Some("application/zip"));
        assert_eq!(
            sniff_media_type(&[0x1f, 0x8b, 0x08, 0x00]),
            Some("application/gzip")
        );
    }

    /// 声明成图片、实际是 HTML/SVG 的字节必须在 commit 前就被识破，
    /// 否则宿主会用插件同源把可执行内容吐回 iframe。
    #[test]
    fn sniffing_rejects_content_that_is_not_allowed_media() {
        for payload in [
            b"<html><script>alert(1)</script>".as_slice(),
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script/></svg>".as_slice(),
            b"".as_slice(),
            b"PNG".as_slice(),
            // UTF-16 BOM 开头的残片：只有 11 位同步字，不是完整 MPEG 帧头。
            [0xff, 0xfe, 0x00].as_slice(),
            [0xff, 0xfe, 0x00, 0x00].as_slice(),
        ] {
            assert_eq!(
                sniff_media_type(payload),
                None,
                "{payload:?} 不该被当成图片"
            );
        }
    }

    #[test]
    fn resolve_accepts_valid_json_and_text_when_declared() {
        let json = br#"{"asset":1}"#;
        assert_eq!(
            resolve_media_type(json, Some("application/json")),
            Some("application/json")
        );
        assert_eq!(
            resolve_media_type(b"hello", Some("text/plain")),
            Some("text/plain")
        );
        assert_eq!(
            resolve_media_type(b"not-json", Some("application/json")),
            None
        );
        assert_eq!(resolve_media_type(json, None), None);
    }

    #[test]
    fn resolve_prefers_sniff_over_declared_json() {
        assert_eq!(
            resolve_media_type(&png(), Some("application/json")),
            Some("image/png")
        );
    }

    #[test]
    fn extension_map_covers_dialog_allowlist() {
        let extensions: Vec<String> = serde_json::from_str(include_str!(
            "../../../../plugin/protocol/v2/files-open-extensions.json"
        ))
        .expect("extension contract");
        for extension in extensions {
            assert!(
                media_type_for_extension(&extension).is_some(),
                "{extension} must be supported by Rust"
            );
        }
        assert_eq!(media_type_for_extension("exe"), None);
    }
}
