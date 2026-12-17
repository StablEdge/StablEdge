//! 流式复制 Skill 目录并按 [`compute_dir_hash`] 口径边读边算目录哈希（Q-87）。
//!
//! 源文件只读一遍：读出的每块字节同时喂给 hasher 并写进快照，内存只有一块
//! [`STREAM_BUFFER_BYTES`] 缓冲，与文件大小无关。上限与 Skill 安装同档（`SKILL_MAX_*`）。
//!
//! [`compute_dir_hash`]: crate::commands::skills::db::compute_dir_hash
//! [`STREAM_BUFFER_BYTES`]: crate::security::stream_digest::STREAM_BUFFER_BYTES

use super::super::error::SkillScriptError;
use crate::commands::skills::db::{dir_hash_rel, update_dir_hash_stream};
use crate::security::skill_install::StagingLimits;
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

/// 快照内单条完整路径（含 `\\?\` 前缀的缓存根 + 相对路径）的 UTF-16 长度上限：Windows
/// extended-length 路径上限 32767，留出余量。按构建临时目录量（比正式快照名长 27 个字符），
/// 偏保守。超过即 `SnapshotPathTooLong`。
pub(crate) const MAX_SNAPSHOT_PATH_UNITS: usize = 32_000;
/// 单个路径段的 UTF-16 长度上限（NTFS 为 255）。
pub(crate) const MAX_PATH_COMPONENT_UNITS: usize = 255;
/// `ERROR_FILENAME_EXCED_RANGE`：系统报文件名或路径太长。
#[cfg(windows)]
const ERROR_FILENAME_EXCED_RANGE: i32 = 206;

/// 快照容量上限。比较一律「超过才拒」，恰好等于上限放行（与 `StagingLimits` 同口径）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SnapshotLimits {
    /// 普通文件数；目录数另按同一上限计（锁目录时每个目录也要占一个句柄）。
    pub max_files: usize,
    pub max_single_file_bytes: u64,
    pub max_total_bytes: u64,
    /// 快照内单条完整路径的 UTF-16 长度上限（超过报 `SnapshotPathTooLong`，不是「太大」）。
    pub max_path_units: usize,
}

impl SnapshotLimits {
    /// 与本地安装预设对齐：50000 个文件、单文件 128 MiB、合计 1 GiB；路径长度另按
    /// [`MAX_SNAPSHOT_PATH_UNITS`]（安装侧没有路径长度 / 深度上限）。
    pub const SKILL: Self = Self {
        max_files: StagingLimits::LOCAL_INSTALL.max_files,
        max_single_file_bytes: StagingLimits::LOCAL_INSTALL.max_single_file_bytes,
        max_total_bytes: StagingLimits::LOCAL_INSTALL.max_expanded_bytes,
        max_path_units: MAX_SNAPSHOT_PATH_UNITS,
    };
}

/// 目标路径与其最后一段 `name` 都在长度上限内，否则 `SnapshotPathTooLong`。
pub(crate) fn check_path_len(
    target: &Path,
    name: &OsStr,
    max_path_units: usize,
) -> Result<(), SkillScriptError> {
    if utf16_units(name) > MAX_PATH_COMPONENT_UNITS
        || utf16_units(target.as_os_str()) > max_path_units
    {
        return Err(SkillScriptError::SnapshotPathTooLong);
    }
    Ok(())
}

fn utf16_units(value: &OsStr) -> usize {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        value.encode_wide().count()
    }
    #[cfg(not(windows))]
    {
        value.to_string_lossy().encode_utf16().count()
    }
}

/// IO 失败：系统报文件名 / 路径超长时归为 `SnapshotPathTooLong`，其余按执行失败。
fn io_failure(error: io::Error) -> SkillScriptError {
    #[cfg(windows)]
    if error.raw_os_error() == Some(ERROR_FILENAME_EXCED_RANGE) {
        return SkillScriptError::SnapshotPathTooLong;
    }
    #[cfg(not(windows))]
    let _ = error;
    SkillScriptError::Execution
}

struct PendingFile {
    rel: String,
    from: PathBuf,
    to: PathBuf,
    #[cfg(unix)]
    permissions: std::fs::Permissions,
}

/// 把 `source` 整棵复制进已存在的空目录 `dest`，返回按写入字节算出的目录哈希（小写十六进制）。
///
/// 符号链接 / 联接点与非普通文件一律拒绝（`PathInvalid`）；超过容量上限返回
/// `SnapshotTooLarge`，路径超长返回 `SnapshotPathTooLong`。上限按元数据先查一遍，复制时再按实际读到的字节复核，
/// 源文件在复制途中变大也拦得住。失败时 `dest` 里可能留有半成品，由调用方删除。
pub(crate) fn copy_tree_hashed(
    source: &Path,
    dest: &Path,
    limits: SnapshotLimits,
) -> Result<String, SkillScriptError> {
    let mut files = collect(source, dest, limits)?;
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    let mut hasher = Sha256::new();
    let mut total = 0_u64;
    for file in &files {
        let mut input = std::fs::File::open(&file.from).map_err(io_failure)?;
        let output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file.to)
            .map_err(io_failure)?;
        let mut tee = TeeReader {
            inner: (&mut input).take(limits.max_single_file_bytes.saturating_add(1)),
            output,
            copied: 0,
        };
        update_dir_hash_stream(&mut hasher, &file.rel, &mut tee)
            .map_err(|_| SkillScriptError::Execution)?;
        total = total.saturating_add(tee.copied);
        if tee.copied > limits.max_single_file_bytes || total > limits.max_total_bytes {
            return Err(SkillScriptError::SnapshotTooLarge);
        }
        #[cfg(unix)]
        std::fs::set_permissions(&file.to, file.permissions.clone())
            .map_err(|_| SkillScriptError::Execution)?;
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 遍历源目录：建好目标目录骨架（含空目录），收集待复制的普通文件并按元数据查上限。
fn collect(
    source: &Path,
    dest: &Path,
    limits: SnapshotLimits,
) -> Result<Vec<PendingFile>, SkillScriptError> {
    let mut pending = vec![(source.to_path_buf(), dest.to_path_buf())];
    let mut files = Vec::new();
    let mut directories = 0_usize;
    let mut bytes = 0_u64;
    while let Some((from, to)) = pending.pop() {
        for entry in std::fs::read_dir(&from).map_err(io_failure)? {
            let entry = entry.map_err(|_| SkillScriptError::Execution)?;
            let kind = entry.file_type().map_err(|_| SkillScriptError::Execution)?;
            let name = entry.file_name();
            let target = to.join(&name);
            if kind.is_symlink() {
                return Err(SkillScriptError::PathInvalid);
            }
            check_path_len(&target, &name, limits.max_path_units)?;
            if kind.is_dir() {
                directories += 1;
                if directories > limits.max_files {
                    return Err(SkillScriptError::SnapshotTooLarge);
                }
                std::fs::create_dir(&target).map_err(io_failure)?;
                pending.push((entry.path(), target));
            } else if kind.is_file() {
                let metadata = entry.metadata().map_err(|_| SkillScriptError::Execution)?;
                bytes = bytes.saturating_add(metadata.len());
                if files.len() >= limits.max_files
                    || metadata.len() > limits.max_single_file_bytes
                    || bytes > limits.max_total_bytes
                {
                    return Err(SkillScriptError::SnapshotTooLarge);
                }
                let path = entry.path();
                files.push(PendingFile {
                    rel: dir_hash_rel(source, &path),
                    from: path,
                    to: target,
                    #[cfg(unix)]
                    permissions: metadata.permissions(),
                });
            } else {
                return Err(SkillScriptError::PathInvalid);
            }
        }
    }
    Ok(files)
}

/// 读到的字节原样写进 `output`：哈希与复制共用一次读取。
struct TeeReader<R, W> {
    inner: R,
    output: W,
    copied: u64,
}

impl<R: Read, W: Write> Read for TeeReader<R, W> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buffer)?;
        self.output.write_all(&buffer[..read])?;
        self.copied = self.copied.saturating_add(read as u64);
        Ok(read)
    }
}

/// 非 Windows 回退（Q-87 第 12 条）：每次运行复制到系统临时目录并当场校验，不缓存、不加锁。
#[cfg(not(windows))]
pub(crate) fn build_temp_snapshot(
    source: &Path,
    expected: &str,
) -> Result<tempfile::TempDir, SkillScriptError> {
    let snapshot = tempfile::Builder::new()
        .prefix("stabledge-skill-snapshot-")
        .tempdir()
        .map_err(|_| SkillScriptError::Execution)?;
    if copy_tree_hashed(source, snapshot.path(), SnapshotLimits::SKILL)? != expected {
        return Err(SkillScriptError::HashMismatch);
    }
    Ok(snapshot)
}
