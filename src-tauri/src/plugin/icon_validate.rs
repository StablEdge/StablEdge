//! PNG icon validation for plugin icons.
//!
//! - 打包（签名包）：必须声明图标，且为 `PLUGIN_ICON_PIXEL_SIZE` 见方的 PNG。
//! - 安装：图标可选（旧包没有图标照常安装）；声明了就校验，旧规格 256px 仍接受。

use std::collections::BTreeMap;
use std::path::Path;

use super::constants::{
    PLUGIN_ICON_LEGACY_PIXEL_SIZE, PLUGIN_ICON_MAX_BYTES, PLUGIN_ICON_MEDIA_TYPE,
    PLUGIN_ICON_PIXEL_SIZE, PLUGIN_ICON_PNG_MAGIC,
};
use super::manifest::{ManifestError, PluginManifest};
use super::package_read::{read_declared_file, resource_path};
use super::registry::PluginRecord;
use base64::{engine::general_purpose::STANDARD, Engine as _};

const ICON_DATA_URL_PREFIX: &str = "data:image/png;base64,";

/// 声明图标对应的包内相对路径（校验 resource 存在、PNG 类型、已列入 `files`）。
fn declared_icon_path(manifest: &PluginManifest) -> Result<Option<String>, ManifestError> {
    let Some(icon) = manifest.icon.as_ref() else {
        return Ok(None);
    };
    let contributions = manifest
        .contributions
        .as_ref()
        .ok_or_else(|| ManifestError::IconInvalid("contributions missing".into()))?;
    let resource = contributions
        .resources
        .iter()
        .find(|item| item.id == icon.resource_id)
        .ok_or_else(|| {
            ManifestError::IconInvalid(format!("resource_id not found: {}", icon.resource_id))
        })?;
    if resource.media_type != PLUGIN_ICON_MEDIA_TYPE {
        return Err(ManifestError::IconInvalid(format!(
            "media_type must be {PLUGIN_ICON_MEDIA_TYPE}"
        )));
    }
    let relative = resource.path.replace('\\', "/");
    if !manifest.files.contains_key(&relative) {
        return Err(ManifestError::IconInvalid(format!(
            "icon path not in files: {relative}"
        )));
    }
    Ok(Some(relative))
}

/// 安装阶段：没有图标放行；有图标则校验文件，接受当前与旧规格尺寸。
pub fn verify_declared_icon(
    manifest: &PluginManifest,
    package_root: &Path,
) -> Result<(), ManifestError> {
    let Some(relative) = declared_icon_path(manifest)? else {
        return Ok(());
    };
    let bytes = std::fs::read(package_root.join(&relative))
        .map_err(|_| ManifestError::IconInvalid(format!("failed to read icon file: {relative}")))?;
    validate_icon_bytes(&bytes)
}

/// 打包阶段门禁：必须声明图标，且为 `PLUGIN_ICON_PIXEL_SIZE` 见方的 PNG。
pub fn require_pack_icon(
    manifest: &PluginManifest,
    payload: &BTreeMap<String, Vec<u8>>,
) -> Result<(), ManifestError> {
    let relative = declared_icon_path(manifest)?.ok_or_else(|| {
        ManifestError::IconInvalid(format!(
            "icon is required: declare a {PLUGIN_ICON_PIXEL_SIZE}x{PLUGIN_ICON_PIXEL_SIZE} PNG resource and reference it from `icon.resource_id`"
        ))
    })?;
    let bytes = payload
        .get(&relative)
        .ok_or_else(|| ManifestError::IconInvalid(format!("icon file missing: {relative}")))?;
    let (width, height) = decode_png_size(bytes)?;
    if width != PLUGIN_ICON_PIXEL_SIZE || height != PLUGIN_ICON_PIXEL_SIZE {
        return Err(ManifestError::IconInvalid(format!(
            "icon must be {PLUGIN_ICON_PIXEL_SIZE}x{PLUGIN_ICON_PIXEL_SIZE}, got {width}x{height}"
        )));
    }
    Ok(())
}

/// 展示期 fail-soft 读插件图标（包内 PNG、哈希与签名清单一致、尺寸合规）为 data URL；任何不合规都是
/// `None`。插件图标命令和对话包裹的图标回退共用。
pub fn read_plugin_icon_data_url(record: &PluginRecord, plugin_root: &Path) -> Option<String> {
    let icon = record.manifest.icon.as_ref()?;
    let path = resource_path(record, &icon.resource_id, PLUGIN_ICON_MEDIA_TYPE)?;
    let bytes = read_declared_file(record, plugin_root, &path, PLUGIN_ICON_MAX_BYTES)?;
    validate_icon_bytes(&bytes).ok()?;
    Some(format!("{ICON_DATA_URL_PREFIX}{}", STANDARD.encode(&bytes)))
}

pub fn validate_icon_bytes(bytes: &[u8]) -> Result<(), ManifestError> {
    let (width, height) = decode_png_size(bytes)?;
    let accepted = [PLUGIN_ICON_PIXEL_SIZE, PLUGIN_ICON_LEGACY_PIXEL_SIZE];
    if width != height || !accepted.contains(&width) {
        return Err(ManifestError::IconInvalid(format!(
            "icon must be {PLUGIN_ICON_PIXEL_SIZE}x{PLUGIN_ICON_PIXEL_SIZE}, got {width}x{height}"
        )));
    }
    Ok(())
}

fn decode_png_size(bytes: &[u8]) -> Result<(u32, u32), ManifestError> {
    if bytes.len() as u64 > PLUGIN_ICON_MAX_BYTES {
        return Err(ManifestError::IconInvalid(format!(
            "icon exceeds {PLUGIN_ICON_MAX_BYTES} bytes"
        )));
    }
    if bytes.len() < PLUGIN_ICON_PNG_MAGIC.len()
        || &bytes[..PLUGIN_ICON_PNG_MAGIC.len()] != PLUGIN_ICON_PNG_MAGIC
    {
        return Err(ManifestError::IconInvalid("not a PNG file".into()));
    }
    let image = image::load_from_memory(bytes)
        .map_err(|error| ManifestError::IconInvalid(format!("png decode failed: {error}")))?;
    Ok((image.width(), image.height()))
}

#[cfg(test)]
pub(crate) fn png_bytes(size: u32) -> Vec<u8> {
    use image::{ImageBuffer, ImageEncoder, Rgba};
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_pixel(size, size, Rgba([10, 20, 30, 255]));
    let mut out = Vec::new();
    image::codecs::png::PngEncoder::new(&mut out)
        .write_image(img.as_raw(), size, size, image::ColorType::Rgba8)
        .expect("encode");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_accepts_current_and_legacy_sizes() {
        assert!(validate_icon_bytes(&png_bytes(200)).is_ok());
        assert!(validate_icon_bytes(&png_bytes(256)).is_ok());
    }

    #[test]
    fn rejects_wrong_size() {
        assert!(matches!(
            validate_icon_bytes(&png_bytes(255)),
            Err(ManifestError::IconInvalid(_))
        ));
    }

    #[test]
    fn rejects_non_png() {
        assert!(matches!(
            validate_icon_bytes(b"not-a-png"),
            Err(ManifestError::IconInvalid(_))
        ));
    }
}
