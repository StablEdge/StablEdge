//! Plugin package and data layout. No other module may hand-build these paths.

use std::path::{Path, PathBuf};

pub const MANIFEST_FILE: &str = "plugin.json";
pub const PAYLOAD_DIR: &str = "payload";
pub const LOGS_DIR: &str = "logs";
pub const DATA_DIR: &str = "data";
pub const CACHE_DIR: &str = "cache";
pub const TMP_DIR: &str = "tmp";
/// Workspace blob 字节存放目录；文件名即 `blob_id`，元数据在 `plugin_blob` 表。
pub const BLOBS_DIR: &str = "blobs";
/// 网页窗口（`plugin::window::web`）的浏览器数据目录：Cookie / 缓存按账号 + 插件隔离，
/// 卸载清数据时随插件数据目录一起删除。
pub const WEB_DIR: &str = "web";
/// 示例卡排序用的「插件最近使用时间」，放在插件包根目录下（`plugin::starter::usage`）。
/// 点开头：plugin_id 只能以小写字母开头，不会和任何插件包目录重名。
pub const STARTER_USAGE_FILE: &str = ".starter-usage.json";
/// 插件开发工作室预览专用的保留 id：预览会话、锚点行和预览数据都挂在它名下，
/// 与任何正式插件互不借用。合法段名，但 manifest 校验拒绝它，正式插件拿不到。
pub const STUDIO_PREVIEW_PLUGIN_ID: &str = "__studio-preview";
/// 工作室预览「本电脑模式」确认审计专用的保留 id：只用来挂确认行（`plugin_worker_audit`），
/// 没有锚点行、会话和数据目录。broker 入口拒绝以它为调用方的请求，确认行因此伪造不了。
pub const STUDIO_PREVIEW_CONFIRM_PLUGIN_ID: &str = "__studio-preview-confirm";

/// 正式插件不能占用的保留 id；manifest 校验（安装与打包共用）据此拒绝。
pub fn is_reserved_plugin_id(plugin_id: &str) -> bool {
    plugin_id == STUDIO_PREVIEW_PLUGIN_ID || plugin_id == STUDIO_PREVIEW_CONFIRM_PLUGIN_ID
}

fn valid_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value != "."
        && value != ".."
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

pub fn validate_plugin_id(plugin_id: &str) -> Result<(), &'static str> {
    if valid_segment(plugin_id) {
        Ok(())
    } else {
        Err("invalid plugin id")
    }
}

pub fn package_version_dir(
    plugin_root: &Path,
    plugin_id: &str,
    version: &str,
) -> Result<PathBuf, &'static str> {
    validate_plugin_id(plugin_id)?;
    if !valid_segment(version) {
        return Err("invalid plugin version");
    }
    Ok(plugin_root.join(plugin_id).join(version))
}

pub fn plugin_data_dir(data_root: &Path, plugin_id: &str) -> Result<PathBuf, &'static str> {
    validate_plugin_id(plugin_id)?;
    Ok(data_root.join(plugin_id))
}

pub fn plugin_web_data_dir(data_root: &Path, plugin_id: &str) -> Result<PathBuf, &'static str> {
    Ok(plugin_data_dir(data_root, plugin_id)?.join(WEB_DIR))
}

pub fn ensure_plugin_data_layout(data_root: &Path, plugin_id: &str) -> std::io::Result<PathBuf> {
    let root = plugin_data_dir(data_root, plugin_id)
        .map_err(|message| std::io::Error::new(std::io::ErrorKind::InvalidInput, message))?;
    for segment in [LOGS_DIR, DATA_DIR, CACHE_DIR, TMP_DIR, BLOBS_DIR] {
        std::fs::create_dir_all(root.join(segment))?;
    }
    Ok(root)
}

/// `blob_id` 由宿主生成的 32 位十六进制，直接当文件名用。这里再校验一次，
/// 保证即使调用方传了别处来的字符串也不可能拼出 `..` 或子目录。
pub fn plugin_blob_path(
    data_root: &Path,
    plugin_id: &str,
    blob_id: &str,
) -> Result<PathBuf, &'static str> {
    let root = plugin_data_dir(data_root, plugin_id)?;
    if blob_id.len() != 32 || !blob_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("invalid blob id");
    }
    Ok(root.join(BLOBS_DIR).join(blob_id))
}

/// 递归累加某个插件数据目录占用的字节数。
///
/// 目录缺失按 0 计，单个条目 stat 失败就跳过：用量只是展示信息，不值得为一次
/// IO 抖动让整个面板报错。`DirEntry::file_type` 不跟随符号链接，所以不会因为
/// 目录里有指回上层的链接而无限递归。
pub fn plugin_data_usage(data_root: &Path, plugin_id: &str) -> u64 {
    match plugin_data_dir(data_root, plugin_id) {
        Ok(root) => directory_usage(&root),
        Err(_) => 0,
    }
}

/// 同上，但统计整棵目录树——用于 `plugindata` 根的总量，包含已卸载但保留了
/// 数据的插件目录。
pub fn directory_usage(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => directory_usage(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map(|meta| meta.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_cannot_escape_private_roots() {
        for invalid in ["", ".", "..", "../escape", "a/b", r"a\b", "with space"] {
            assert!(validate_plugin_id(invalid).is_err());
        }
    }

    /// 保留 id 要能拼出私有数据目录，排除正式插件靠的是 manifest 校验而不是这里。
    #[test]
    fn studio_preview_id_is_a_valid_segment() {
        assert!(validate_plugin_id(STUDIO_PREVIEW_PLUGIN_ID).is_ok());
        let root = Path::new("/data");
        assert_eq!(
            plugin_data_dir(root, STUDIO_PREVIEW_PLUGIN_ID).unwrap(),
            root.join(STUDIO_PREVIEW_PLUGIN_ID)
        );
    }

    #[test]
    fn blob_ids_cannot_escape_the_blob_dir() {
        let root = Path::new("/data");
        for invalid in [
            "",
            "..",
            "../../etc/passwd",
            "a/b",
            r"a\b",
            "0123456789abcdef0123456789abcde",   // 31 位
            "0123456789abcdef0123456789abcdef0", // 33 位
            "0123456789abcdef0123456789abcdeg",  // 非十六进制
        ] {
            assert!(
                plugin_blob_path(root, "com.example.plugin", invalid).is_err(),
                "{invalid} 应该被拒绝"
            );
        }
        let valid = plugin_blob_path(
            root,
            "com.example.plugin",
            "0123456789abcdef0123456789abcdef",
        );
        assert_eq!(
            valid.unwrap(),
            root.join("com.example.plugin")
                .join(BLOBS_DIR)
                .join("0123456789abcdef0123456789abcdef")
        );
    }

    #[test]
    fn usage_counts_nested_files_and_tolerates_missing_dirs() {
        let temp = tempfile::tempdir().expect("temp data root");
        let root = temp.path();
        assert_eq!(plugin_data_usage(root, "com.example.plugin"), 0);

        let plugin = ensure_plugin_data_layout(root, "com.example.plugin").expect("layout");
        assert_eq!(plugin_data_usage(root, "com.example.plugin"), 0);

        std::fs::write(plugin.join(BLOBS_DIR).join("a"), [0u8; 300]).expect("blob");
        std::fs::write(plugin.join(LOGS_DIR).join("b.log"), [0u8; 40]).expect("log");
        assert_eq!(plugin_data_usage(root, "com.example.plugin"), 340);
    }

    /// 非法 plugin_id 走的是 `plugin_data_dir` 的校验，不能因为「统计」这个
    /// 入口就绕过去读到别的目录。
    #[test]
    fn usage_refuses_to_walk_outside_the_data_root() {
        let temp = tempfile::tempdir().expect("temp data root");
        assert_eq!(plugin_data_usage(temp.path(), "../.."), 0);
    }
}
