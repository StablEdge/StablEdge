//! 宿主共享的限额 zip 解包核心（Q136-A7）。
//!
//! 第三方 / 市场 / 本地 Skill、插件与全局 Worker 的解包都走这里，统一防护：
//! - 压缩包字节数、条目数、单文件字节数、解压总字节数上限；
//! - 单条目压缩比上限（可按预设关闭）；
//! - 路径穿越：`enclosed_name` 之外再要求每一段都是普通名字（拒绝 `..`、`.`、
//!   绝对路径与盘符），并拒绝符号链接条目。
//!
//! 字节数一律按**实际写出**的字节计：每个条目用 `take(预算 + 1)` 读，不信任 zip 头
//! 里声明的 size（声明只用于提前拒绝明显超限的条目）。
//!
//! 原子语义：`destination` 必须是调用方专用的暂存目录；任何一步失败都会删除整个
//! `destination`，不留半截文件。调用方确认成功后再 rename 到最终位置。
//!
//! 企业 Skill 下行的脚本归档（`enterprise_skills::scripts::archive`）不走这里。

mod budget;
mod limits;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod tests;

pub use limits::{ExtractLimits, DEFAULT_MAX_COMPRESSION_RATIO, RATIO_EXEMPT_BYTES};

use crate::security::stream_digest::HashingWriter;
use budget::EntryBudget;
use std::fs;
use std::io::{Read, Seek, Write};
use std::path::{Component, Path, PathBuf};

/// Unix `st_mode` 的文件类型位与符号链接类型值。
const UNIX_FILE_TYPE_MASK: u32 = 0o170000;
const UNIX_SYMLINK_TYPE: u32 = 0o120000;

#[derive(Debug, thiserror::Error)]
pub enum ArchiveExtractError {
    #[error("压缩包无法解析")]
    InvalidArchive,
    #[error("压缩包超过允许大小")]
    ArchiveTooLarge,
    #[error("压缩包条目数超过上限")]
    TooManyEntries,
    #[error("单个文件解压后超过允许大小")]
    FileTooLarge,
    #[error("解压后总大小超过允许大小")]
    ExpandedTooLarge,
    #[error("压缩包条目的压缩比超过上限")]
    CompressionRatioTooHigh,
    #[error("压缩包包含不安全路径")]
    UnsafePath,
    #[error("压缩包包含符号链接")]
    SymlinkRejected,
    #[error("解压写盘失败")]
    Io(#[source] std::io::Error),
}

impl From<std::io::Error> for ArchiveExtractError {
    fn from(error: std::io::Error) -> Self {
        // 解压流里的 CRC 不符、deflate 数据损坏都以 InvalidData 报出，归为包本身无效。
        if error.kind() == std::io::ErrorKind::InvalidData {
            Self::InvalidArchive
        } else {
            Self::Io(error)
        }
    }
}

/// 写出一个普通文件后交给观察者的事实（Q-75）：解包时顺手算好 sha256，调用方不必再读一遍。
pub struct ExtractedFile<'a> {
    /// 从 1 起的条目序号（含目录与未选中条目），与 `total` 一起用于进度。
    pub index: usize,
    /// 中央目录条目总数。
    pub total: usize,
    /// 写到 `destination` 下的相对路径。
    pub relative: &'a Path,
    pub size: u64,
    pub sha256: [u8; 32],
}

/// 把整个压缩包解到 `destination`；条目数（含目录条目）在解包前就按中央目录检查。
/// 失败时删除 `destination`。
pub fn extract_all<R: Read + Seek>(
    reader: R,
    archive_len: u64,
    destination: &Path,
    limits: &ExtractLimits,
) -> Result<(), ArchiveExtractError> {
    extract_all_observed(reader, archive_len, destination, limits, |_| {})
}

/// [`extract_all`] 加按文件回调：每写完一个普通文件调用一次 `observe`，其余行为不变。
pub fn extract_all_observed<R, O>(
    reader: R,
    archive_len: u64,
    destination: &Path,
    limits: &ExtractLimits,
    mut observe: O,
) -> Result<(), ArchiveExtractError>
where
    R: Read + Seek,
    O: FnMut(ExtractedFile<'_>),
{
    let select = |path: &Path| Some(path.to_path_buf());
    let inner = extract_inner(
        reader,
        archive_len,
        destination,
        limits,
        true,
        select,
        &mut observe,
    );
    finish(inner, destination)
}

/// 只解出 `select` 选中的条目：`select` 收到已校验的相对路径，返回写到 `destination`
/// 下的相对路径，返回 `None` 表示跳过。条目数与字节上限只计选中的条目；整个压缩包
/// 的规模由 `max_archive_bytes` 约束。失败时删除 `destination`。
pub fn extract_selected<R, F>(
    reader: R,
    archive_len: u64,
    destination: &Path,
    limits: &ExtractLimits,
    select: F,
) -> Result<(), ArchiveExtractError>
where
    R: Read + Seek,
    F: FnMut(&Path) -> Option<PathBuf>,
{
    let inner = extract_inner(
        reader,
        archive_len,
        destination,
        limits,
        false,
        select,
        &mut |_| {},
    );
    finish(inner, destination)
}

/// 把单个条目读进内存（manifest、SKILL.md 这类小文件），最多 `max_bytes` 字节，
/// 并按 `max_ratio` 检查压缩比。超过 `max_bytes` 返回 [`ArchiveExtractError::FileTooLarge`]。
pub fn read_entry_limited(
    entry: &mut zip::read::ZipFile<'_>,
    archive_len: u64,
    max_bytes: u64,
    max_ratio: Option<u64>,
) -> Result<Vec<u8>, ArchiveExtractError> {
    let budget = EntryBudget::new(entry, archive_len, max_bytes, max_ratio, u64::MAX);
    let mut buffer = Vec::new();
    budget.copy(entry, &mut buffer)?;
    Ok(buffer)
}

fn finish(
    result: Result<(), ArchiveExtractError>,
    destination: &Path,
) -> Result<(), ArchiveExtractError> {
    if result.is_err() {
        let _ = fs::remove_dir_all(destination);
    }
    result
}

fn extract_inner<R, F>(
    reader: R,
    archive_len: u64,
    destination: &Path,
    limits: &ExtractLimits,
    precheck_entries: bool,
    mut select: F,
    observe: &mut dyn FnMut(ExtractedFile<'_>),
) -> Result<(), ArchiveExtractError>
where
    R: Read + Seek,
    F: FnMut(&Path) -> Option<PathBuf>,
{
    if archive_len > limits.max_archive_bytes {
        return Err(ArchiveExtractError::ArchiveTooLarge);
    }
    fs::create_dir_all(destination)?;
    let mut archive =
        zip::ZipArchive::new(reader).map_err(|_| ArchiveExtractError::InvalidArchive)?;
    if precheck_entries && archive.len() > limits.max_entries {
        return Err(ArchiveExtractError::TooManyEntries);
    }
    let mut entries = 0usize;
    let mut expanded = 0u64;
    let total = archive.len();
    for index in 0..total {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| ArchiveExtractError::InvalidArchive)?;
        let relative = entry
            .enclosed_name()
            .ok_or(ArchiveExtractError::UnsafePath)?;
        validate_relative_path(&relative)?;
        let Some(target) = select(&relative) else {
            continue;
        };
        validate_relative_path(&target)?;
        if is_symlink(&entry) {
            return Err(ArchiveExtractError::SymlinkRejected);
        }
        entries += 1;
        if entries > limits.max_entries {
            return Err(ArchiveExtractError::TooManyEntries);
        }
        let output = destination.join(&target);
        if entry.is_dir() {
            fs::create_dir_all(&output)?;
            continue;
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent)?;
        }
        let budget = EntryBudget::new(
            &entry,
            archive_len,
            limits.max_single_file_bytes,
            limits.max_compression_ratio,
            limits.max_expanded_bytes.saturating_sub(expanded),
        );
        let mut file = HashingWriter::new(fs::File::create(&output)?);
        let written = budget.copy(&mut entry, &mut file)?;
        let (mut file, _, sha256) = file.finish();
        file.flush()?;
        expanded = expanded.saturating_add(written);
        observe(ExtractedFile {
            index: index + 1,
            total,
            relative: &target,
            size: written,
            sha256,
        });
    }
    Ok(())
}

fn is_symlink(entry: &zip::read::ZipFile<'_>) -> bool {
    entry
        .unix_mode()
        .is_some_and(|mode| mode & UNIX_FILE_TYPE_MASK == UNIX_SYMLINK_TYPE)
}

/// 相对路径的每一段都必须是普通名字：拒绝空路径、绝对路径、盘符、`..` 与 `.`。
fn validate_relative_path(path: &Path) -> Result<(), ArchiveExtractError> {
    if path.as_os_str().is_empty() || path.is_absolute() {
        return Err(ArchiveExtractError::UnsafePath);
    }
    if path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(ArchiveExtractError::UnsafePath);
    }
    Ok(())
}
