//! 把已构建的插件包解到指定目录并逐文件核对哈希，供不走安装流程的场景（工作室预览）复用。
//!
//! 解包限额与路径安全规则沿用安装器（`installer::extract`），这里只多做一步
//! `verify_files`：确保目录里的字节与 manifest 的 `files` 一致，之后读资源只信这份目录。

use std::path::Path;

use super::installer::{self, InstallError};
use super::manifest::PluginManifest;

/// 解包并核对；任一步失败都删掉 `destination`，不留半成品。
pub(crate) fn extract_verified(
    bytes: &[u8],
    manifest: &PluginManifest,
    destination: &Path,
) -> Result<(), InstallError> {
    installer::extract(bytes, destination)?;
    if let Err(error) = manifest.verify_files(destination) {
        let _ = std::fs::remove_dir_all(destination);
        return Err(error.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_bytes_that_are_not_a_package_and_leaves_nothing_behind() {
        let root = tempfile::tempdir().expect("root");
        let destination = root.path().join("package");
        let manifest: PluginManifest = serde_json::from_value(serde_json::json!({
            "schema_version": 3,
            "plugin_id": "com.example.unpack",
            "name": "Unpack",
            "version": "1.0.0",
            "minimum_app_version": "0.3.7",
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Test"
        }))
        .expect("manifest");
        let result = extract_verified(b"not a zip", &manifest, &destination);
        assert!(matches!(result, Err(InstallError::InvalidPackage)));
        assert!(!destination.exists());
    }
}
