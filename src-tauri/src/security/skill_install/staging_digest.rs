//! staging 的单遍摘要表（Q-75）：复制 / 解包时顺手算好每个文件的 (size, sha256)，
//! 来源哈希、候选哈希与预览文件清单都从这张表推导，不再为每个用途各读一遍文件。
//!
//! 整体哈希按相对路径字典序依次喂入 `rel`、`0`、`size`（小端 u64）、`sha256`（32 字节），
//! 候选哈希是同一算法在候选子树上的结果（相对路径以候选目录为根）。预览与提交复核
//! 都走 [`subtree_hash`]，两端算法一致；哈希只在内存会话里比对，不落盘。
//!
//! 内存：表只存 path、size、sha，与文件大小无关；文件内容一律经
//! `stream_digest` 以固定缓冲流式读取。

use super::super::error::SkillInstallError;
use super::super::progress::{ProgressReporter, PHASE_VERIFYING};
use super::super::types::SkillInstallFile;
use super::normalize_relative;
use crate::security::stream_digest::{digest_reader, to_hex};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// 候选位于来源根目录时的 `relative_path`。
pub(in crate::security::skill_install) const ROOT_RELATIVE: &str = ".";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::security::skill_install) struct FileDigest {
    pub(in crate::security::skill_install) size: u64,
    pub(in crate::security::skill_install) sha256: [u8; 32],
}

/// 相对来源根的 `/` 分隔路径 → 摘要；`BTreeMap` 保证与旧实现相同的字典序。
pub(in crate::security::skill_install) type DigestTable = BTreeMap<String, FileDigest>;

/// `prefix` 子树内的条目，路径改为相对子树根；`""` 或 `"."` 表示整棵树。
fn subtree<'a>(
    table: &'a DigestTable,
    prefix: &'a str,
) -> impl Iterator<Item = (&'a str, &'a FileDigest)> + 'a {
    let whole = prefix.is_empty() || prefix == ROOT_RELATIVE;
    table.iter().filter_map(move |(key, digest)| {
        if whole {
            return Some((key.as_str(), digest));
        }
        let rest = key.strip_prefix(prefix)?.strip_prefix('/')?;
        Some((rest, digest))
    })
}

/// 子树整体哈希（十六进制）。
pub(in crate::security::skill_install) fn subtree_hash(
    table: &DigestTable,
    prefix: &str,
) -> String {
    let mut hasher = Sha256::new();
    for (relative, digest) in subtree(table, prefix) {
        hasher.update(relative.as_bytes());
        hasher.update([0]);
        hasher.update(digest.size.to_le_bytes());
        hasher.update(digest.sha256);
    }
    format!("{:x}", hasher.finalize())
}

/// 子树的文件清单（预览展示与风险识别用）。
pub(in crate::security::skill_install) fn describe(
    table: &DigestTable,
    prefix: &str,
) -> Vec<SkillInstallFile> {
    subtree(table, prefix)
        .map(|(relative, digest)| SkillInstallFile {
            path: relative.to_string(),
            size: digest.size,
            sha256: to_hex(&digest.sha256),
        })
        .collect()
}

/// 把 `/` 分隔的相对路径逐段拼到 `root` 下（避免 Windows 上混用分隔符）。
pub(in crate::security::skill_install) fn join_relative(root: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .filter(|segment| !segment.is_empty() && *segment != ROOT_RELATIVE)
        .fold(root.to_path_buf(), |path, segment| path.join(segment))
}

/// 只看元数据的遍历：(相对路径, 绝对路径, 字节数)，按相对路径排序；遇符号链接拒绝。
pub(in crate::security::skill_install) fn collect_files(
    root: &Path,
) -> Result<Vec<(String, PathBuf, u64)>, SkillInstallError> {
    let mut result = Vec::new();
    collect_files_inner(root, root, &mut result)?;
    result.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(result)
}

fn collect_files_inner(
    root: &Path,
    current: &Path,
    result: &mut Vec<(String, PathBuf, u64)>,
) -> Result<(), SkillInstallError> {
    for entry in fs::read_dir(current)? {
        let path = entry?.path();
        let metadata = fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() {
            return Err(SkillInstallError::SymlinkRejected);
        }
        if metadata.is_dir() {
            collect_files_inner(root, &path, result)?;
        } else if metadata.is_file() {
            let relative = path
                .strip_prefix(root)
                .map_err(|_| SkillInstallError::UnsafePath)?;
            result.push((normalize_relative(relative), path, metadata.len()));
        }
    }
    Ok(())
}

/// 整棵树重新流式读一遍建表，按文件数上报校验进度。
pub(in crate::security::skill_install) fn digest_directory(
    root: &Path,
) -> Result<DigestTable, SkillInstallError> {
    let files = collect_files(root)?;
    let total = files.len() as u64;
    let mut reporter = ProgressReporter::new(PHASE_VERIFYING, total);
    let mut table = DigestTable::new();
    for (index, (relative, path, _)) in files.into_iter().enumerate() {
        let (size, sha256) = digest_reader(&mut fs::File::open(&path)?)?;
        table.insert(relative, FileDigest { size, sha256 });
        reporter.tick(index as u64 + 1);
    }
    reporter.finish();
    Ok(table)
}

/// 复制 / 解包时建的表与落盘结果核对：元数据遍历得到的 (路径, 大小) 集合必须与表完全一致
/// （大小写不敏感文件系统上的同名条目、解包时被覆盖的重复条目都会让两者不一致），
/// 不一致就整盘重算，保证表反映的是实际落盘内容。
pub(in crate::security::skill_install) fn confirm_table(
    root: &Path,
    table: DigestTable,
) -> Result<DigestTable, SkillInstallError> {
    let listing = collect_files(root)?;
    let consistent = listing.len() == table.len()
        && listing.iter().all(|(relative, _, size)| {
            table
                .get(relative)
                .is_some_and(|digest| digest.size == *size)
        });
    if consistent {
        Ok(table)
    } else {
        digest_directory(root)
    }
}

/// 提交前复核：来源根目录只流式读一遍，同时给出来源哈希与任意候选的哈希。
pub(in crate::security::skill_install) struct RecheckedSource {
    table: DigestTable,
}

impl RecheckedSource {
    pub(in crate::security::skill_install) fn source_hash(&self) -> String {
        subtree_hash(&self.table, "")
    }

    /// `relative_path` 是候选相对来源根的路径（根目录为 `"."`）。
    pub(in crate::security::skill_install) fn candidate_hash(&self, relative_path: &str) -> String {
        subtree_hash(&self.table, relative_path)
    }
}

/// 在阻塞线程池里做提交前复核，不占用异步运行时线程。
pub(in crate::security::skill_install) async fn recheck_source(
    root: PathBuf,
) -> Result<RecheckedSource, SkillInstallError> {
    let table = tokio::task::spawn_blocking(move || digest_directory(&root))
        .await
        .map_err(|error| SkillInstallError::Io(std::io::Error::other(error.to_string())))??;
    Ok(RecheckedSource { table })
}

#[cfg(test)]
#[path = "staging_digest_tests.rs"]
mod tests;
