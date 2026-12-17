//! 单个资源的内容校验：文件头、大小上限、图片重编码、SVG 净化、字体表目录与视频容器头。
//! 小资源整份读进内存处理（≤ 20 MB）；字体和视频大小不限，只顺序读开头一段。

use super::asset_refs::AssetRef;
use super::codes;
use super::constants::{MAX_ICON_PNG_BYTES, MAX_IMAGE_SOURCE_BYTES, MAX_SVG_BYTES};
use super::entry_names::{extension_of, EXT_OTF, EXT_SVG};
use super::error::{ThemeError, ThemeResult};
use super::image_reencode::reencode;
use super::report::ThemeAssetKind;
use super::sfnt::inspect_font;
use super::sniff::{sniff_for_ext, Sniffed, SNIFF_BYTES};
use super::svg_sanitize::sanitize_svg;
use std::io::{Cursor, Read};

const OTF_MIME: &str = "font/otf";
const SVG_MIME: &str = "image/svg+xml";

/// 处理后要落盘的小资源。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmallAsset {
    pub bytes: Vec<u8>,
    pub ext: &'static str,
    pub mime: &'static str,
}

/// 原样落盘的大资源（字体、视频）的校验结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamedAsset {
    pub mime: &'static str,
    pub family: Option<String>,
}

pub fn is_streamed(kind: ThemeAssetKind) -> bool {
    matches!(kind, ThemeAssetKind::Font | ThemeAssetKind::Video)
}

fn ext_of(r: &AssetRef) -> &str {
    extension_of(&r.path).unwrap_or_default()
}

/// 小资源原始字节的上限。
pub fn source_limit(r: &AssetRef) -> u64 {
    match (r.kind, ext_of(r)) {
        (ThemeAssetKind::Icon, EXT_SVG) => MAX_SVG_BYTES,
        (ThemeAssetKind::Icon, _) => MAX_ICON_PNG_BYTES,
        _ => MAX_IMAGE_SOURCE_BYTES,
    }
}

fn too_large(r: &AssetRef) -> ThemeError {
    ThemeError::new(
        codes::ASSET_TOO_LARGE,
        format!("资源超过大小上限：{}", r.path),
    )
}

/// 从读取器读入小资源（多读 1 字节判断超限）。
pub fn read_small<R: Read + ?Sized>(reader: &mut R, r: &AssetRef) -> ThemeResult<Vec<u8>> {
    let limit = source_limit(r);
    let mut bytes = Vec::new();
    Read::take(reader, limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| ThemeError::io("读取主题资源失败", error))?;
    if bytes.len() as u64 > limit {
        return Err(too_large(r));
    }
    Ok(bytes)
}

/// 校验并转换一个小资源。
pub fn process_small(raw: &[u8], r: &AssetRef) -> ThemeResult<SmallAsset> {
    if raw.len() as u64 > source_limit(r) {
        return Err(too_large(r));
    }
    let head = &raw[..raw.len().min(SNIFF_BYTES)];
    let sniffed = sniff_for_ext(head, ext_of(r), &r.path)?;
    if sniffed == Sniffed::Svg {
        return Ok(SmallAsset {
            bytes: sanitize_svg(raw)?,
            ext: EXT_SVG,
            mime: SVG_MIME,
        });
    }
    let out = reencode(raw, sniffed, r.kind, &r.path)?;
    Ok(SmallAsset {
        bytes: out.bytes,
        ext: out.ext,
        mime: out.mime,
    })
}

fn read_head<R: Read + ?Sized>(reader: &mut R) -> ThemeResult<Vec<u8>> {
    let mut head = Vec::with_capacity(SNIFF_BYTES);
    Read::take(reader, SNIFF_BYTES as u64)
        .read_to_end(&mut head)
        .map_err(|error| ThemeError::io("读取主题资源失败", error))?;
    Ok(head)
}

/// 顺序读字体 / 视频的开头：文件头、字体表目录和 `name` 表。`total_len` 是资源总字节数。
pub fn check_streamed<R: Read + ?Sized>(
    reader: &mut R,
    r: &AssetRef,
    total_len: u64,
) -> ThemeResult<StreamedAsset> {
    let head = read_head(reader)?;
    let ext = ext_of(r);
    let sniffed = sniff_for_ext(&head, ext, &r.path)?;
    match r.kind {
        ThemeAssetKind::Font => {
            let mut chained = Cursor::new(head).chain(reader);
            let family = inspect_font(&mut chained, sniffed, total_len).map_err(|reason| {
                ThemeError::new(
                    codes::FONT_INVALID,
                    format!("字体 {} 不合法：{reason}", r.path),
                )
            })?;
            let mime = if ext == EXT_OTF {
                OTF_MIME
            } else {
                sniffed.mime()
            };
            Ok(StreamedAsset { mime, family })
        }
        ThemeAssetKind::Video => Ok(StreamedAsset {
            mime: sniffed.mime(),
            family: None,
        }),
        _ => Err(ThemeError::new(codes::VIDEO_INVALID, "不是字体或视频资源")),
    }
}
