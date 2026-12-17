//! `UI_THEME_*` 错误码（登记在 `docs/error-codes.md` §68）。宿主命令、Skill 网关路由与
//! 导入报告共用同一组字符串。

pub const PACKAGE_INVALID: &str = "UI_THEME_PACKAGE_INVALID";
pub const PACKAGE_UNREADABLE: &str = "UI_THEME_PACKAGE_UNREADABLE";
pub const SCHEMA_TOO_NEW: &str = "UI_THEME_SCHEMA_TOO_NEW";
pub const APP_TOO_OLD: &str = "UI_THEME_APP_TOO_OLD";
pub const MANIFEST_MISSING: &str = "UI_THEME_MANIFEST_MISSING";
pub const MANIFEST_INVALID: &str = "UI_THEME_MANIFEST_INVALID";
pub const MANIFEST_TOO_LARGE: &str = "UI_THEME_MANIFEST_TOO_LARGE";
pub const TEXT_INVALID: &str = "UI_THEME_TEXT_INVALID";
pub const EXTERNAL_LINK: &str = "UI_THEME_EXTERNAL_LINK";
pub const ENTRY_UNSAFE: &str = "UI_THEME_ENTRY_UNSAFE";
pub const ENTRY_DUPLICATE: &str = "UI_THEME_ENTRY_DUPLICATE";
pub const ENTRY_SYMLINK: &str = "UI_THEME_ENTRY_SYMLINK";
pub const ENTRY_ENCRYPTED: &str = "UI_THEME_ENTRY_ENCRYPTED";
pub const ENTRY_COMPRESSION: &str = "UI_THEME_ENTRY_COMPRESSION";
pub const COMPRESSION_RATIO: &str = "UI_THEME_COMPRESSION_RATIO";
pub const TOO_MANY_ENTRIES: &str = "UI_THEME_TOO_MANY_ENTRIES";
pub const EXTENSION_REJECTED: &str = "UI_THEME_EXTENSION_REJECTED";
pub const HEADER_MISMATCH: &str = "UI_THEME_HEADER_MISMATCH";
pub const ASSETS_TOO_LARGE: &str = "UI_THEME_ASSETS_TOO_LARGE";
pub const ASSET_MISSING: &str = "UI_THEME_ASSET_MISSING";
pub const ASSET_REF_INVALID: &str = "UI_THEME_ASSET_REF_INVALID";
pub const ASSET_TOO_LARGE: &str = "UI_THEME_ASSET_TOO_LARGE";
pub const ASSET_LIMIT: &str = "UI_THEME_ASSET_LIMIT";
pub const IMAGE_INVALID: &str = "UI_THEME_IMAGE_INVALID";
pub const SVG_INVALID: &str = "UI_THEME_SVG_INVALID";
pub const FONT_INVALID: &str = "UI_THEME_FONT_INVALID";
pub const VIDEO_INVALID: &str = "UI_THEME_VIDEO_INVALID";
pub const TOKEN_VALUE_INVALID: &str = "UI_THEME_TOKEN_VALUE_INVALID";
pub const TOKEN_REFERENCE_INVALID: &str = "UI_THEME_TOKEN_REFERENCE_INVALID";
pub const TOKEN_CYCLE: &str = "UI_THEME_TOKEN_CYCLE";
pub const TOKEN_MONOTONIC: &str = "UI_THEME_TOKEN_MONOTONIC";
pub const LAYOUT_INVALID: &str = "UI_THEME_LAYOUT_INVALID";
#[cfg(feature = "gui")]
pub const LAYOUT_BACKUP_INVALID: &str = "UI_THEME_LAYOUT_BACKUP_INVALID";
#[cfg(feature = "gui")]
pub const DISK_SPACE: &str = "UI_THEME_DISK_SPACE";
#[cfg(feature = "gui")]
pub const CANCELLED: &str = "UI_THEME_CANCELLED";
pub const NOT_FOUND: &str = "UI_THEME_NOT_FOUND";
pub const ID_INVALID: &str = "UI_THEME_ID_INVALID";
#[cfg(feature = "gui")]
pub const ASSET_NOT_IN_MANIFEST: &str = "UI_THEME_ASSET_NOT_IN_MANIFEST";
#[cfg(feature = "gui")]
pub const READ_RANGE_INVALID: &str = "UI_THEME_READ_RANGE_INVALID";
pub const EXPORT_PATH_INVALID: &str = "UI_THEME_EXPORT_PATH_INVALID";
pub const STORE_CORRUPT: &str = "UI_THEME_STORE_CORRUPT";
#[cfg(feature = "gui")]
pub const REPLACE_MISMATCH: &str = "UI_THEME_REPLACE_MISMATCH";
pub const IO: &str = "UI_THEME_IO";
/// 命令层：阻塞任务没跑完就被丢弃（运行时关闭）。
pub const TASK_FAILED: &str = "UI_THEME_TASK_FAILED";
/// Skill 网关：打包的源目录 / 输出路径在受保护目录（应用数据、安装目录、系统目录）里或不存在。
pub const PATH_OUT_OF_SCOPE: &str = "UI_THEME_PATH_OUT_OF_SCOPE";
/// Skill 网关：预览请求的路径不是存在的 `.sdt` 绝对路径。
pub const OPEN_REQUEST_INVALID: &str = "UI_THEME_OPEN_REQUEST_INVALID";

// ---- 导入报告里的提醒（不拦） ----
pub const WARN_CONTRAST_LOW: &str = "UI_THEME_WARN_CONTRAST_LOW";
pub const WARN_VIDEO_LARGE: &str = "UI_THEME_WARN_VIDEO_LARGE";
pub const WARN_TOKEN_DROPPED: &str = "UI_THEME_WARN_TOKEN_DROPPED";
pub const WARN_FILE_DROPPED: &str = "UI_THEME_WARN_FILE_DROPPED";
#[cfg(feature = "gui")]
pub const WARN_DISK_CHECK_SKIPPED: &str = "UI_THEME_WARN_DISK_CHECK_SKIPPED";

/// 全部错误码（不含提醒），报告里的字符串码据此换回 `&'static str`。
#[cfg(feature = "gui")]
pub const ALL: &[&str] = &[
    PACKAGE_INVALID,
    PACKAGE_UNREADABLE,
    SCHEMA_TOO_NEW,
    APP_TOO_OLD,
    MANIFEST_MISSING,
    MANIFEST_INVALID,
    MANIFEST_TOO_LARGE,
    TEXT_INVALID,
    EXTERNAL_LINK,
    ENTRY_UNSAFE,
    ENTRY_DUPLICATE,
    ENTRY_SYMLINK,
    ENTRY_ENCRYPTED,
    ENTRY_COMPRESSION,
    COMPRESSION_RATIO,
    TOO_MANY_ENTRIES,
    EXTENSION_REJECTED,
    HEADER_MISMATCH,
    ASSETS_TOO_LARGE,
    ASSET_MISSING,
    ASSET_REF_INVALID,
    ASSET_TOO_LARGE,
    ASSET_LIMIT,
    IMAGE_INVALID,
    SVG_INVALID,
    FONT_INVALID,
    VIDEO_INVALID,
    TOKEN_VALUE_INVALID,
    TOKEN_REFERENCE_INVALID,
    TOKEN_CYCLE,
    TOKEN_MONOTONIC,
    LAYOUT_INVALID,
    LAYOUT_BACKUP_INVALID,
    DISK_SPACE,
    CANCELLED,
    NOT_FOUND,
    ID_INVALID,
    ASSET_NOT_IN_MANIFEST,
    READ_RANGE_INVALID,
    EXPORT_PATH_INVALID,
    STORE_CORRUPT,
    REPLACE_MISMATCH,
    IO,
    TASK_FAILED,
    PATH_OUT_OF_SCOPE,
    OPEN_REQUEST_INVALID,
];

#[cfg(all(test, feature = "gui"))]
mod tests {
    #[test]
    fn codes_are_unique_and_prefixed() {
        let mut seen = std::collections::BTreeSet::new();
        for code in super::ALL {
            assert!(code.starts_with("UI_THEME_"), "{code}");
            assert!(seen.insert(*code), "duplicate {code}");
        }
    }
}
