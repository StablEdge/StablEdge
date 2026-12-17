//! `.sdt` 主题包的只读摘要：`manifest.json` 里的名称、作者、版本、描述，以及根目录的
//! `icon.png` / `preview.png`。主程序的导入弹窗、Windows 资源管理器扩展（缩略图、悬停提示）、
//! Linux 缩略图器共用这一份，三处显示一致。
//!
//! 约束：只读中央目录和两三个小条目；manifest ≤ 256 KB、图标 ≤ 1 MB；PNG 只查文件头和
//! IHDR 的宽高（≤ 8192），不解码；不写盘、不联网；所有出错都返回 `Err`，不 panic。
//! 是否是合法主题（白名单、资源闭集等）由宿主的完整校验判断，这里不管。

use serde_json::Value;
use std::collections::BTreeMap;
use std::fmt;
use std::io::{Read, Seek};

pub const MANIFEST_FILE: &str = "manifest.json";
pub const ICON_FILE: &str = "icon.png";
pub const PREVIEW_FILE: &str = "preview.png";
pub const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
pub const MAX_IMAGE_BYTES: u64 = 1024 * 1024;
pub const MAX_IMAGE_DIMENSION: u32 = 8192;
pub const MAX_ENTRIES: usize = 400;
pub const MAX_TEXT_CHARS: usize = 200;
const THEME_FORMAT: &str = "stabledge-theme";
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const IHDR_TYPE: &[u8] = b"IHDR";
const IHDR_TYPE_OFFSET: usize = 12;
const IHDR_WIDTH_OFFSET: usize = 16;
const IHDR_HEIGHT_OFFSET: usize = 20;
const NEWLINE: char = '\n';

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PeekError {
    /// 不是 zip，或中央目录损坏。
    NotZip,
    TooManyEntries,
    ManifestMissing,
    ManifestTooLarge,
    /// manifest 不是 JSON 对象，或 `format` 不是 StablEdge 主题。
    NotTheme,
    /// 条目加密、压缩方式不认识或读取失败。
    EntryUnreadable,
}

impl fmt::Display for PeekError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            Self::NotZip => "not a zip archive",
            Self::TooManyEntries => "too many entries",
            Self::ManifestMissing => "manifest.json missing",
            Self::ManifestTooLarge => "manifest.json too large",
            Self::NotTheme => "not a StablEdge theme",
            Self::EntryUnreadable => "entry unreadable",
        };
        f.write_str(text)
    }
}

impl std::error::Error for PeekError {}

/// 摘要。文字已去掉控制字符（保留换行）并截到 200 字。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ThemeSummary {
    pub id: Option<String>,
    pub name: BTreeMap<String, String>,
    pub description: BTreeMap<String, String>,
    pub author: Option<String>,
    pub version: Option<String>,
}

impl ThemeSummary {
    /// 按语言取名字：先精确匹配，再按主语言（`zh-CN` → `zh`）前缀，最后取任意一个。
    pub fn localized_name(&self, locale: &str) -> Option<&str> {
        pick_localized(&self.name, locale)
    }

    pub fn localized_description(&self, locale: &str) -> Option<&str> {
        pick_localized(&self.description, locale)
    }
}

fn pick_localized<'a>(map: &'a BTreeMap<String, String>, locale: &str) -> Option<&'a str> {
    let primary = locale.split('-').next().unwrap_or(locale);
    map.get(locale)
        .or_else(|| {
            map.iter()
                .find(|(key, _)| key.split('-').next() == Some(primary))
                .map(|(_, v)| v)
        })
        .or_else(|| map.values().next())
        .map(String::as_str)
}

/// 取哪张图：缩略图要图标优先，导入弹窗要预览图优先。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageChoice {
    IconFirst,
    PreviewFirst,
}

/// 包里的一张 PNG 原图（只查过文件头和宽高）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeekImage {
    pub file: &'static str,
    pub width: u32,
    pub height: u32,
    pub png: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peek {
    pub summary: ThemeSummary,
    pub image: Option<PeekImage>,
}

/// 摘要加一张图。图读不出来不算错（`image = None`），摘要读不出来才返回 `Err`。
pub fn peek<R: Read + Seek>(reader: R, choice: ImageChoice) -> Result<Peek, PeekError> {
    let mut archive = open(reader)?;
    let summary = summary_from(&mut archive)?;
    let image = image_from(&mut archive, choice);
    Ok(Peek { summary, image })
}

pub fn read_summary<R: Read + Seek>(reader: R) -> Result<ThemeSummary, PeekError> {
    summary_from(&mut open(reader)?)
}

pub fn read_image<R: Read + Seek>(
    reader: R,
    choice: ImageChoice,
) -> Result<Option<PeekImage>, PeekError> {
    Ok(image_from(&mut open(reader)?, choice))
}

fn open<R: Read + Seek>(reader: R) -> Result<zip::ZipArchive<R>, PeekError> {
    let archive = zip::ZipArchive::new(reader).map_err(|_| PeekError::NotZip)?;
    if archive.len() > MAX_ENTRIES {
        return Err(PeekError::TooManyEntries);
    }
    Ok(archive)
}

/// 读一个条目，最多 `limit` 字节；超了返回 `TooLarge`。
enum EntryRead {
    Missing,
    TooLarge,
    Bytes(Vec<u8>),
}

fn read_entry<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    name: &str,
    limit: u64,
) -> Result<EntryRead, PeekError> {
    let entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(zip::result::ZipError::FileNotFound) => return Ok(EntryRead::Missing),
        Err(_) => return Err(PeekError::EntryUnreadable),
    };
    if entry.size() > limit {
        return Ok(EntryRead::TooLarge);
    }
    let mut bytes = Vec::new();
    entry
        .take(limit.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| PeekError::EntryUnreadable)?;
    if bytes.len() as u64 > limit {
        return Ok(EntryRead::TooLarge);
    }
    Ok(EntryRead::Bytes(bytes))
}

fn summary_from<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
) -> Result<ThemeSummary, PeekError> {
    let bytes = match read_entry(archive, MANIFEST_FILE, MAX_MANIFEST_BYTES)? {
        EntryRead::Missing => return Err(PeekError::ManifestMissing),
        EntryRead::TooLarge => return Err(PeekError::ManifestTooLarge),
        EntryRead::Bytes(bytes) => bytes,
    };
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| PeekError::NotTheme)?;
    let object = value.as_object().ok_or(PeekError::NotTheme)?;
    if object.get("format").and_then(Value::as_str) != Some(THEME_FORMAT) {
        return Err(PeekError::NotTheme);
    }
    let text = |key: &str| object.get(key).and_then(Value::as_str).map(clean_text);
    Ok(ThemeSummary {
        id: text("id"),
        name: localized(object.get("name")),
        description: localized(object.get("description")),
        author: text("author"),
        version: text("version"),
    })
}

fn localized(value: Option<&Value>) -> BTreeMap<String, String> {
    value
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(locale, text)| {
                    text.as_str()
                        .map(|text| (clean_text(locale), clean_text(text)))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn clean_text(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control() || *c == NEWLINE)
        .take(MAX_TEXT_CHARS)
        .collect()
}

fn image_from<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    choice: ImageChoice,
) -> Option<PeekImage> {
    let order = match choice {
        ImageChoice::IconFirst => [ICON_FILE, PREVIEW_FILE],
        ImageChoice::PreviewFirst => [PREVIEW_FILE, ICON_FILE],
    };
    order
        .into_iter()
        .find_map(|file| match read_entry(archive, file, MAX_IMAGE_BYTES) {
            Ok(EntryRead::Bytes(png)) => {
                let (width, height) = png_dimensions(&png)?;
                Some(PeekImage {
                    file,
                    width,
                    height,
                    png,
                })
            }
            _ => None,
        })
}

fn read_u32_be(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(offset..offset.checked_add(4)?)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

/// PNG 文件头 + 第一个块必须是 IHDR，宽高非零且 ≤ 8192。
pub fn png_dimensions(png: &[u8]) -> Option<(u32, u32)> {
    if !png.starts_with(PNG_SIGNATURE) {
        return None;
    }
    if png.get(IHDR_TYPE_OFFSET..IHDR_WIDTH_OFFSET)? != IHDR_TYPE {
        return None;
    }
    let width = read_u32_be(png, IHDR_WIDTH_OFFSET)?;
    let height = read_u32_be(png, IHDR_HEIGHT_OFFSET)?;
    let valid = |edge: u32| edge > 0 && edge <= MAX_IMAGE_DIMENSION;
    (valid(width) && valid(height)).then_some((width, height))
}

#[cfg(test)]
mod tests;
