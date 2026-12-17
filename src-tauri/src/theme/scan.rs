//! 解包前的中央目录预检（方案 3.3、3.5）：条目名、扩展名、加密、压缩方式、软链、
//! 忽略大小写的同名、声明的压缩比与资源总量，并读出 `manifest.json`。只读元数据，不解压
//! 资源；解压时 `archive_extract` 还会按实际写出的字节再查一遍。

use super::codes;
use super::constants::{
    MAX_COMPRESSION_RATIO, MAX_ENTRIES, MAX_MANIFEST_BYTES, MAX_NON_STREAM_ASSET_BYTES,
};
use super::entry_names::{classify, EntryClass, DIR_FONTS, DIR_MEDIA};
use super::error::{ThemeError, ThemeResult};
use crate::security::archive_extract::RATIO_EXEMPT_BYTES;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Seek};
use zip::CompressionMethod;

const UNIX_FILE_TYPE_MASK: u32 = 0o170000;
const UNIX_SYMLINK_TYPE: u32 = 0o120000;
const BACKSLASH: char = '\\';

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScannedFile {
    pub index: usize,
    pub size: u64,
    pub compressed: u64,
    /// 字体和视频：大小不限，不计入 80 MB。
    pub streamed: bool,
}

#[derive(Debug, Clone)]
pub struct PackageScan {
    /// 普通文件（不含目录条目），键是包内路径。
    pub files: BTreeMap<String, ScannedFile>,
    pub manifest: Vec<u8>,
    /// 中央目录声明的解压后总字节数（磁盘空间预检用）。
    #[cfg(feature = "gui")]
    pub declared_total: u64,
}

impl PackageScan {
    pub fn names(&self) -> BTreeSet<String> {
        self.files.keys().cloned().collect()
    }
}

fn ratio_exceeded(size: u64, compressed: u64) -> bool {
    size > RATIO_EXEMPT_BYTES && size / compressed.max(1) > MAX_COMPRESSION_RATIO
}

pub fn scan_archive<R: Read + Seek>(archive: &mut zip::ZipArchive<R>) -> ThemeResult<PackageScan> {
    if archive.len() > MAX_ENTRIES {
        return Err(ThemeError::new(
            codes::TOO_MANY_ENTRIES,
            "主题包条目数超过 400",
        ));
    }
    let mut files = BTreeMap::new();
    let mut seen = BTreeSet::new();
    #[cfg(feature = "gui")]
    let mut declared_total = 0u64;
    let mut non_stream_total = 0u64;
    let mut manifest_index = None;
    for index in 0..archive.len() {
        let entry = archive
            .by_index_raw(index)
            .map_err(|_| ThemeError::new(codes::PACKAGE_INVALID, "主题包无法解析"))?;
        let name = entry.name().to_string();
        if name.contains(BACKSLASH) {
            return Err(ThemeError::new(
                codes::ENTRY_UNSAFE,
                format!("包内条目名不合法：{name}"),
            ));
        }
        if entry.encrypted() {
            return Err(ThemeError::new(
                codes::ENTRY_ENCRYPTED,
                "主题包不能含加密条目",
            ));
        }
        if !matches!(
            entry.compression(),
            CompressionMethod::Stored | CompressionMethod::Deflated
        ) {
            return Err(ThemeError::new(
                codes::ENTRY_COMPRESSION,
                "主题包只认 stored / deflate",
            ));
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & UNIX_FILE_TYPE_MASK == UNIX_SYMLINK_TYPE)
        {
            return Err(ThemeError::new(codes::ENTRY_SYMLINK, "主题包包含符号链接"));
        }
        if !seen.insert(name.to_lowercase()) {
            return Err(ThemeError::new(
                codes::ENTRY_DUPLICATE,
                format!("主题包有同名条目：{name}"),
            ));
        }
        let class = classify(&name)?;
        if class == EntryClass::Directory {
            continue;
        }
        let streamed = matches!(&class, EntryClass::Asset { dir, .. } if *dir == DIR_FONTS || *dir == DIR_MEDIA);
        let (size, compressed) = (entry.size(), entry.compressed_size());
        if !streamed && ratio_exceeded(size, compressed) {
            return Err(ThemeError::new(
                codes::COMPRESSION_RATIO,
                format!("条目压缩比过高：{name}"),
            ));
        }
        #[cfg(feature = "gui")]
        {
            declared_total = declared_total.saturating_add(size);
        }
        if !streamed {
            non_stream_total = non_stream_total.saturating_add(size);
        }
        if class == EntryClass::Manifest {
            manifest_index = Some(index);
        }
        files.insert(
            name,
            ScannedFile {
                index,
                size,
                compressed,
                streamed,
            },
        );
    }
    if non_stream_total > MAX_NON_STREAM_ASSET_BYTES {
        return Err(ThemeError::new(
            codes::ASSETS_TOO_LARGE,
            "字体和视频以外的资源合计超过 80 MB",
        ));
    }
    let index = manifest_index
        .ok_or_else(|| ThemeError::new(codes::MANIFEST_MISSING, "主题包缺少 manifest.json"))?;
    let manifest = read_manifest(archive, index)?;
    Ok(PackageScan {
        files,
        manifest,
        #[cfg(feature = "gui")]
        declared_total,
    })
}

fn read_manifest<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    index: usize,
) -> ThemeResult<Vec<u8>> {
    let entry = archive
        .by_index(index)
        .map_err(|_| ThemeError::new(codes::PACKAGE_INVALID, "manifest.json 无法读取"))?;
    let mut bytes = Vec::new();
    entry
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ThemeError::new(codes::PACKAGE_INVALID, "manifest.json 无法读取"))?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(ThemeError::new(
            codes::MANIFEST_TOO_LARGE,
            "manifest.json 超过 256 KB",
        ));
    }
    Ok(bytes)
}
