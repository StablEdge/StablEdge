//! 包裹资源的安装期 / 打包期硬校验，和展示期读图标。
//!
//! 路径是否在 `payload/` 下、是否列入 `files` 已在清单校验（`validate_v3_chat_chips`）里查过；
//! 这里按包内实际文件查大小（图标 ≤1MB、单个附件 ≤32MB、一个包裹的附件合计 ≤64MB）和图标
//! 文件头。展示期的 [`chip_icon_data_url`] 是 fail-soft：读不出就回退插件图标。

use std::collections::BTreeMap;
use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine as _};

use super::image::sniff_chip_icon;
use crate::plugin::icon_validate::read_plugin_icon_data_url;
use crate::plugin::manifest::{
    ManifestError, PluginChatChipContribution, PluginManifest, CHAT_CHIP_FILES_TOTAL_MAX_BYTES,
    CHAT_CHIP_FILE_MAX_BYTES, CHAT_CHIP_ICON_MAX_BYTES,
};
use crate::plugin::package_read::read_declared_file;
use crate::plugin::registry::PluginRecord;

const FIELD_FILES_TOTAL: &str = "content.files";

fn chips(manifest: &PluginManifest) -> impl Iterator<Item = &PluginChatChipContribution> {
    manifest
        .contributions
        .iter()
        .flat_map(|contributions| contributions.chat_chips.iter())
}

fn missing(chip: &str, path: &str) -> ManifestError {
    ManifestError::ChatChipResourceInvalid(format!("{chip}: {path}: file missing"))
}

fn too_large(chip: &str, path: &str, limit: u64) -> ManifestError {
    ManifestError::ChatChipTooLarge(format!("{chip}: {path}: exceeds {limit} bytes"))
}

/// 逐个包裹检查；`size_of` 给包内文件大小，`read` 读图标字节，文件不在都返回 `None`。
fn verify_with(
    manifest: &PluginManifest,
    size_of: impl Fn(&str) -> Option<u64>,
    read: impl Fn(&str) -> Option<Vec<u8>>,
) -> Result<(), ManifestError> {
    for chip in chips(manifest) {
        if let Some(icon) = chip.icon.as_deref() {
            let size = size_of(icon).ok_or_else(|| missing(&chip.id, icon))?;
            if size > CHAT_CHIP_ICON_MAX_BYTES {
                return Err(too_large(&chip.id, icon, CHAT_CHIP_ICON_MAX_BYTES));
            }
            let bytes = read(icon).ok_or_else(|| missing(&chip.id, icon))?;
            sniff_chip_icon(&bytes).map_err(|reason| {
                ManifestError::ChatChipResourceInvalid(format!("{}: {icon}: {reason}", chip.id))
            })?;
        }
        let mut total = 0u64;
        for file in chip.static_files() {
            let size = size_of(file).ok_or_else(|| missing(&chip.id, file))?;
            if size > CHAT_CHIP_FILE_MAX_BYTES {
                return Err(too_large(&chip.id, file, CHAT_CHIP_FILE_MAX_BYTES));
            }
            total = total.saturating_add(size);
            if total > CHAT_CHIP_FILES_TOTAL_MAX_BYTES {
                return Err(too_large(
                    &chip.id,
                    FIELD_FILES_TOTAL,
                    CHAT_CHIP_FILES_TOTAL_MAX_BYTES,
                ));
            }
        }
    }
    Ok(())
}

/// 安装：在已解包、已核对哈希的暂存目录里检查。
pub fn verify_chat_chip_resources(
    manifest: &PluginManifest,
    package_root: &Path,
) -> Result<(), ManifestError> {
    verify_with(
        manifest,
        |relative| {
            std::fs::metadata(package_root.join(relative))
                .ok()
                .filter(std::fs::Metadata::is_file)
                .map(|metadata| metadata.len())
        },
        |relative| std::fs::read(package_root.join(relative)).ok(),
    )
}

/// 安装时的包内贡献资源校验：示例卡背景图 + 对话包裹的图标和附件，installer 只调这一处。
pub fn verify_contribution_resources(
    manifest: &PluginManifest,
    package_root: &Path,
) -> Result<(), ManifestError> {
    crate::plugin::starter::package::verify_starter_images(manifest, package_root)?;
    verify_chat_chip_resources(manifest, package_root)
}

/// 打包：在内存里的 payload 上检查，作者出包前就能看到原因。
pub fn require_pack_chat_chip_resources(
    manifest: &PluginManifest,
    payload: &BTreeMap<String, Vec<u8>>,
) -> Result<(), ManifestError> {
    verify_with(
        manifest,
        |relative| payload.get(relative).map(|bytes| bytes.len() as u64),
        |relative| payload.get(relative).cloned(),
    )
}

/// 展示：包裹声明的图标转 data URL（类型按文件头）；没声明、哈希不符、超限或不是图片时回退
/// 插件图标，插件图标也没有就是 `None`（前端再回退通用图标）。
pub fn chip_icon_data_url(
    record: &PluginRecord,
    plugin_root: &Path,
    chip: &PluginChatChipContribution,
) -> Option<String> {
    chip.icon
        .as_deref()
        .and_then(|icon| read_declared_file(record, plugin_root, icon, CHAT_CHIP_ICON_MAX_BYTES))
        .and_then(|bytes| {
            let media_type = sniff_chip_icon(&bytes).ok()?;
            Some(format!(
                "data:{media_type};base64,{}",
                STANDARD.encode(&bytes)
            ))
        })
        .or_else(|| read_plugin_icon_data_url(record, plugin_root))
}
