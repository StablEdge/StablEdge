//! 按清单哈希读包内文件。界面资源（[`PluginWorkspaceService::asset`]）和工作室预览包的
//! 词表（`plugin_studio::preview_i18n`）都走这一条，预览不另开不校验的读法。
//!
//! [`PluginWorkspaceService::asset`]: super::PluginWorkspaceService::asset

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

use super::PluginWorkspaceError;

/// 读 `root` 下的 `relative`：两端 canonicalize 后目标仍须在 `root` 之内（否则
/// `UnsafePath`），且是不超过 `max_bytes` 的普通文件、sha256 与 `expected_sha256` 一致
/// （不区分大小写）；其余失败都是 `AssetInvalid`。返回 canonical 路径和文件字节。
pub(crate) fn read_verified(
    root: &Path,
    relative: &Path,
    expected_sha256: &str,
    max_bytes: u64,
) -> Result<(PathBuf, Vec<u8>), PluginWorkspaceError> {
    let canonical_root = root
        .canonicalize()
        .map_err(|_| PluginWorkspaceError::AssetInvalid)?;
    let canonical_target = root
        .join(relative)
        .canonicalize()
        .map_err(|_| PluginWorkspaceError::AssetInvalid)?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err(PluginWorkspaceError::UnsafePath);
    }
    let metadata = canonical_target
        .metadata()
        .map_err(|_| PluginWorkspaceError::AssetInvalid)?;
    if !metadata.is_file() || metadata.len() > max_bytes {
        return Err(PluginWorkspaceError::AssetInvalid);
    }
    let bytes = std::fs::read(&canonical_target).map_err(|_| PluginWorkspaceError::AssetInvalid)?;
    let actual = format!("{:x}", Sha256::digest(&bytes));
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        return Err(PluginWorkspaceError::AssetInvalid);
    }
    Ok((canonical_target, bytes))
}

#[cfg(test)]
#[path = "verified_read_tests.rs"]
mod tests;
