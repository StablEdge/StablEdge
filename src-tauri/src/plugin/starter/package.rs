//! 示例卡背景图与「查看」按钮图标的安装期 / 打包期硬校验：清单里引用的每张图都要过 [`inspect_starter_image`]，
//! 不合规直接拒绝安装。展示期的 [`display_data_url`] 是 fail-soft：不合规只丢背景。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine as _};

use super::image::{inspect_starter_image, STARTER_IMAGE_MAX_BYTES};
use crate::plugin::manifest::{valid_starter_image_path, ManifestError, PluginManifest};
use crate::plugin::package_read::read_declared_file;
use crate::plugin::registry::PluginRecord;

/// 清单静态卡引用到的全部图片路径（背景图 + 查看按钮图标，去重）。
pub fn declared_starter_images(manifest: &PluginManifest) -> BTreeSet<&str> {
    let cards = || {
        manifest
            .contributions
            .iter()
            .flat_map(|contributions| contributions.starter_cards.iter())
    };
    cards()
        .filter_map(|card| card.background.as_ref())
        .flat_map(|background| background.layers())
        .filter_map(|layer| layer.image_path())
        .chain(
            cards()
                .filter_map(|card| card.view.as_ref())
                .filter_map(|view| view.icon.as_deref()),
        )
        .collect()
}

fn check(relative: &str, bytes: Option<&[u8]>) -> Result<(), ManifestError> {
    let bytes = bytes
        .ok_or_else(|| ManifestError::StarterImageInvalid(format!("{relative}: file missing")))?;
    inspect_starter_image(bytes)
        .map(|_| ())
        .map_err(|reason| ManifestError::StarterImageInvalid(format!("{relative}: {reason}")))
}

/// 安装：在已解包、已核对哈希的暂存目录里逐张检查。
pub fn verify_starter_images(
    manifest: &PluginManifest,
    package_root: &Path,
) -> Result<(), ManifestError> {
    for relative in declared_starter_images(manifest) {
        let bytes = std::fs::read(package_root.join(relative)).ok();
        check(relative, bytes.as_deref())?;
    }
    Ok(())
}

/// 展示：已安装包里的一张图转成 data URL。路径不合规、哈希对不上、文件头 / 大小 / 动图
/// 不过都返回 `None`，该卡不画背景。
pub fn display_data_url(
    record: &PluginRecord,
    plugin_root: &Path,
    relative: &str,
) -> Option<String> {
    if !valid_starter_image_path(relative, &record.manifest.files) {
        return None;
    }
    let bytes = read_declared_file(record, plugin_root, relative, STARTER_IMAGE_MAX_BYTES)?;
    let info = inspect_starter_image(&bytes).ok()?;
    Some(format!(
        "data:{};base64,{}",
        info.media_type,
        STANDARD.encode(&bytes)
    ))
}

/// 打包：在内存里的 payload 上检查，作者在出包前就能看到原因。
pub fn require_pack_starter_images(
    manifest: &PluginManifest,
    payload: &BTreeMap<String, Vec<u8>>,
) -> Result<(), ManifestError> {
    for relative in declared_starter_images(manifest) {
        check(relative, payload.get(relative).map(Vec::as_slice))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::starter::resolve::tests::manifest_json;

    const IMAGE: &str = "payload/resources/card.webp";

    fn webp() -> Vec<u8> {
        let mut chunk = b"VP8L".to_vec();
        chunk.extend_from_slice(&5u32.to_le_bytes());
        chunk.extend_from_slice(&[0x2F, 0xFF, 0xC0, 0x3F, 0x00, 0x00]);
        let mut bytes = b"RIFF".to_vec();
        bytes.extend_from_slice(&((4 + chunk.len()) as u32).to_le_bytes());
        bytes.extend_from_slice(b"WEBP");
        bytes.extend_from_slice(&chunk);
        bytes
    }

    #[test]
    fn pack_checks_every_declared_background_image() {
        let manifest: PluginManifest = serde_json::from_value(manifest_json()).unwrap();
        assert_eq!(
            declared_starter_images(&manifest)
                .into_iter()
                .collect::<Vec<_>>(),
            [IMAGE]
        );
        let mut payload = BTreeMap::new();
        assert!(matches!(
            require_pack_starter_images(&manifest, &payload),
            Err(ManifestError::StarterImageInvalid(message)) if message.contains("missing")
        ));
        payload.insert(IMAGE.to_owned(), b"GIF89a".to_vec());
        assert!(require_pack_starter_images(&manifest, &payload).is_err());
        payload.insert(IMAGE.to_owned(), webp());
        assert!(require_pack_starter_images(&manifest, &payload).is_ok());
    }
}
