//! 扩展名 → 媒体类型的 crate 级常量表。
//!
//! 产物登记（`agent_output`）按扩展名推断 `mime_type` 时只查这里。插件侧的
//! `plugin/workspace/blob_media.rs` 目前另有一张**允许集**，语义是安全白名单而不是
//! 推断表；两边重合的扩展名值必须一致（见下方单测），以后收敛为「先查本表、再按
//! 允许集过滤」时结果不变。

/// 键为小写、不带点的扩展名；同一扩展名只出现一次。
pub const EXTENSION_MEDIA_TYPES: &[(&str, &str)] = &[
    // 文档 / 数据
    ("csv", "text/csv"),
    (
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    ("htm", "text/html"),
    ("html", "text/html"),
    ("json", "application/json"),
    ("md", "text/plain"),
    ("pdf", "application/pdf"),
    (
        "pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
    ("txt", "text/plain"),
    (
        "xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    ("zip", "application/zip"),
    // 图片
    ("gif", "image/gif"),
    ("jpeg", "image/jpeg"),
    ("jpg", "image/jpeg"),
    ("png", "image/png"),
    ("svg", "image/svg+xml"),
    ("webp", "image/webp"),
    // 视频
    ("avi", "video/x-msvideo"),
    ("m4v", "video/x-m4v"),
    ("mkv", "video/x-matroska"),
    ("mov", "video/quicktime"),
    ("mp4", "video/mp4"),
    // 云盘应用内预览（`cloud_open::preview`）按本表放行；前端 `fileTypes.ts` 把 ogv 当作可直接播放的视频。
    ("ogv", "video/ogg"),
    ("webm", "video/webm"),
    // 音频
    ("aac", "audio/aac"),
    ("flac", "audio/flac"),
    ("m4a", "audio/mp4"),
    ("mp3", "audio/mpeg"),
    ("ogg", "audio/ogg"),
    ("opus", "audio/opus"),
    ("wav", "audio/wav"),
];

/// 按扩展名（不带点，大小写不敏感）查媒体类型；表里没有时返回 `None`，默认值由调用方决定。
pub fn media_type_for_extension(extension: &str) -> Option<&'static str> {
    EXTENSION_MEDIA_TYPES
        .iter()
        .find(|(known, _)| known.eq_ignore_ascii_case(extension))
        .map(|(_, media_type)| *media_type)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn media_types_cover_audio_and_video() {
        let expected = [
            ("mp4", "video/mp4"),
            ("mov", "video/quicktime"),
            ("webm", "video/webm"),
            ("mkv", "video/x-matroska"),
            ("mp3", "audio/mpeg"),
            ("m4a", "audio/mp4"),
            ("wav", "audio/wav"),
            ("ogg", "audio/ogg"),
            ("flac", "audio/flac"),
        ];
        for (extension, media_type) in expected {
            assert_eq!(
                media_type_for_extension(extension),
                Some(media_type),
                "{extension}"
            );
        }
    }

    /// 与 `plugin/workspace/blob_media.rs::media_type_for_extension` 现有取值逐项一致，
    /// 两表收敛时插件允许集的判定结果不会变。
    #[test]
    fn media_types_match_plugin_blob_values() {
        let plugin_values = [
            ("wav", "audio/wav"),
            ("mp3", "audio/mpeg"),
            ("flac", "audio/flac"),
            ("ogg", "audio/ogg"),
            ("m4a", "audio/mp4"),
            ("png", "image/png"),
            ("jpg", "image/jpeg"),
            ("jpeg", "image/jpeg"),
            ("gif", "image/gif"),
            ("webp", "image/webp"),
            ("pdf", "application/pdf"),
            ("zip", "application/zip"),
            ("json", "application/json"),
            ("txt", "text/plain"),
        ];
        for (extension, media_type) in plugin_values {
            assert_eq!(
                media_type_for_extension(extension),
                Some(media_type),
                "{extension}"
            );
        }
    }

    #[test]
    fn media_type_lookup_ignores_case_and_rejects_unknown() {
        assert_eq!(media_type_for_extension("MP4"), Some("video/mp4"));
        assert_eq!(media_type_for_extension("Mov"), Some("video/quicktime"));
        assert_eq!(media_type_for_extension("unknownext"), None);
        assert_eq!(media_type_for_extension(""), None);
    }

    #[test]
    fn media_type_table_keys_are_unique_lowercase() {
        let mut seen = HashSet::new();
        for (extension, _) in EXTENSION_MEDIA_TYPES {
            assert_eq!(*extension, extension.to_ascii_lowercase());
            assert!(!extension.starts_with('.'));
            assert!(seen.insert(*extension), "duplicate {extension}");
        }
    }
}
