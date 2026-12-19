//! Plugin display metadata constants (icon / i18n / type). Zero magic values.

pub const MAX_RPC_FRAME_BYTES: usize = 32 * 1024 * 1024;
pub const RPC_TIMEOUT_SECS: u64 = 30;
/// macOS、Linux 下结束插件进程的等待上限（`process.rs` 里这两个平台合用的分支用；domode 漏了
/// 这个常量，Windows 不编这段所以没暴露，与 macos 分支的修法一致）。
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub const SHUTDOWN_TIMEOUT_SECS: u64 = 3;
pub const PLUGIN_BROKER_HEADER: &str = "x-stabledge-plugin-token";
pub const MAX_PACKAGE_BYTES: u64 = 256 * 1024 * 1024;
/// 插件包 `plugin.json` 的读取上限（按实际读出字节计，不信任 zip 头声明）。
pub const MAX_MANIFEST_BYTES: u64 = 256 * 1024;

/// 插件包解包上限（Q136-A7）。整包与解压总量都沿用原有的 256 MiB；单文件不另设更严的
/// 上限（插件可以带单个较大的运行时资源），只受总量约束。条目数取 10 000：官方插件目前
/// 不到 20 个文件，留足打包运行时依赖的余量；闭合文件集校验另外要求条目与 manifest 一一对应。
/// 压缩比用共享核心的默认值。
pub const PACKAGE_EXTRACT_LIMITS: crate::security::archive_extract::ExtractLimits =
    crate::security::archive_extract::ExtractLimits {
        max_entries: 10_000,
        max_archive_bytes: MAX_PACKAGE_BYTES,
        max_expanded_bytes: MAX_PACKAGE_BYTES,
        max_single_file_bytes: MAX_PACKAGE_BYTES,
        max_compression_ratio: Some(
            crate::security::archive_extract::DEFAULT_MAX_COMPRESSION_RATIO,
        ),
    };

/// Exact PNG edge length required for newly packed plugins (icon is mandatory at pack time).
pub const PLUGIN_ICON_PIXEL_SIZE: u32 = 200;
/// Edge length of icons in packages built before the 200px rule; still accepted at install.
pub const PLUGIN_ICON_LEGACY_PIXEL_SIZE: u32 = 256;
/// Max icon file size in bytes (500 KiB).
pub const PLUGIN_ICON_MAX_BYTES: u64 = 500 * 1024;
pub const PLUGIN_ICON_MEDIA_TYPE: &str = "image/png";
pub const PLUGIN_ICON_PNG_MAGIC: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

pub const PLUGIN_DISPLAY_NAME_MAX_CHARS: usize = 80;
pub const PLUGIN_DESCRIPTION_MAX_CHARS: usize = 200;
pub const PLUGIN_I18N_LABEL_MAX_CHARS: usize = 40;
pub const PLUGIN_I18N_PATH_PREFIX: &str = "payload/i18n/";
/// Max size of one `ui_catalog` JSON delivered to the plugin iframe (256 KiB).
pub const PLUGIN_I18N_CATALOG_MAX_BYTES: u64 = 256 * 1024;

pub const PLUGIN_TYPE_WORKSPACE: &str = "workspace";
pub const PLUGIN_TYPE_KNOWLEDGE: &str = "knowledge";
pub const PLUGIN_TYPE_SKILL: &str = "skill";
pub const PLUGIN_TYPE_INTEGRATION: &str = "integration";
pub const PLUGIN_TYPE_UTILITY: &str = "utility";

pub const PLUGIN_TYPES: &[&str] = &[
    PLUGIN_TYPE_WORKSPACE,
    PLUGIN_TYPE_KNOWLEDGE,
    PLUGIN_TYPE_SKILL,
    PLUGIN_TYPE_INTEGRATION,
    PLUGIN_TYPE_UTILITY,
];

pub fn is_valid_plugin_type(value: &str) -> bool {
    PLUGIN_TYPES.contains(&value)
}

pub fn is_valid_locale_tag(value: &str) -> bool {
    let bytes = value.as_bytes();
    match bytes.len() {
        2 => bytes.iter().all(|b| b.is_ascii_lowercase()),
        5 => {
            bytes[0].is_ascii_lowercase()
                && bytes[1].is_ascii_lowercase()
                && bytes[2] == b'-'
                && bytes[3].is_ascii_uppercase()
                && bytes[4].is_ascii_uppercase()
        }
        _ => false,
    }
}

pub fn is_valid_ui_catalog_path(value: &str) -> bool {
    let normalized = value.replace('\\', "/");
    normalized.starts_with(PLUGIN_I18N_PATH_PREFIX)
        && normalized.to_ascii_lowercase().ends_with(".json")
        && normalized.len() > PLUGIN_I18N_PATH_PREFIX.len() + ".json".len()
}
