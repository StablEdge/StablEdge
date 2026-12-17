//! 主题的窗口图标（`brand.windowIcon`，方案 2.6 / U1）：从账号主题库读出导入时已重编码的
//! 正方形 PNG，限尺寸、限内存解码成 RGBA，交给命令层套到窗口、任务栏和托盘上。

use super::codes;
use super::constants::{IMAGE_DECODE_MAX_ALLOC, WINDOW_ICON_EDGE};
use super::error::{ThemeError, ThemeResult};
use super::store::{asset_path, find_asset, read_manifest, read_meta, theme_dir};
use std::io::Cursor;
use std::path::Path;

/// 解码后的 RGBA 像素与宽高。
pub struct DecodedIcon {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// 导入时已缩到 256 以内；这里放宽到 4 倍只为容错，仍远小于背景图的上限。
const DECODE_MAX_EDGE: u32 = WINDOW_ICON_EDGE * 4;
/// 1024² RGBA 是 4 MB；解码器的临时分配再留余量，且不超过主题图片的总上限。
const DECODE_MAX_ALLOC: u64 = 64 * 1024 * 1024;

fn decode_png(raw: &[u8]) -> ThemeResult<DecodedIcon> {
    let invalid = |error: image::ImageError| {
        ThemeError::new(codes::IMAGE_INVALID, format!("窗口图标解不开：{error}"))
    };
    let mut reader = image::io::Reader::with_format(Cursor::new(raw), image::ImageFormat::Png);
    let mut limits = image::io::Limits::default();
    limits.max_image_width = Some(DECODE_MAX_EDGE);
    limits.max_image_height = Some(DECODE_MAX_EDGE);
    limits.max_alloc = Some(DECODE_MAX_ALLOC.min(IMAGE_DECODE_MAX_ALLOC));
    reader.limits(limits);
    let rgba = reader.decode().map_err(invalid)?.to_rgba8();
    let (width, height) = rgba.dimensions();
    Ok(DecodedIcon {
        rgba: rgba.into_raw(),
        width,
        height,
    })
}

/// 读主题的窗口图标。主题不在库里返回 `NOT_FOUND`；主题没有窗口图标返回 `Ok(None)`。
pub fn load(themes_root: &Path, theme_id: &str) -> ThemeResult<Option<DecodedIcon>> {
    let dir = theme_dir(themes_root, theme_id)?;
    let manifest = read_manifest(&dir)?;
    let Some(hash) = manifest.brand.and_then(|brand| brand.window_icon) else {
        return Ok(None);
    };
    let meta = read_meta(&dir)?;
    let asset = find_asset(&meta.assets, &hash)?;
    let raw = std::fs::read(asset_path(&dir, asset)?)
        .map_err(|error| ThemeError::io("读取窗口图标失败", error))?;
    decode_png(&raw).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut out = Vec::new();
        image::DynamicImage::new_rgba8(width, height)
            .write_to(&mut Cursor::new(&mut out), image::ImageOutputFormat::Png)
            .unwrap();
        out
    }

    #[test]
    fn decodes_small_png() {
        let icon = decode_png(&png(32, 32)).unwrap();
        assert_eq!(
            (icon.width, icon.height, icon.rgba.len()),
            (32, 32, 32 * 32 * 4)
        );
    }

    #[test]
    fn rejects_oversized_and_garbage() {
        assert!(decode_png(&png(DECODE_MAX_EDGE + 1, 1)).is_err());
        assert!(decode_png(b"not a png").is_err());
    }

    #[test]
    fn missing_theme_is_not_found() {
        let root = std::env::temp_dir().join("se-window-icon-test-missing");
        let error = load(&root, "t0123456789abcdef").err().unwrap();
        assert_eq!(error.code, codes::NOT_FOUND);
    }
}
