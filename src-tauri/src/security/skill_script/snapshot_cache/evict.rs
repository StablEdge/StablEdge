//! 缓存根下的精确删除、崩溃半成品清理、冷快照登记，以及账号目录与升级前旧缓存根的整体
//! 清理（仅 Windows，Q-87 / Q-94）。
//!
//! 删除只针对给定根的**直接子项**，且名字必须是本功能的形状（见 `naming`）；不做通配、不跟随
//! 链接；目标是符号链接 / 联接点，或类型不对（该是目录的是文件、该是文件的是目录）时拒绝。
//! 根本身只用非递归的 `remove_dir` 删：混进不认识的东西就留着。

use super::location::ACCOUNT_MANIFEST;
use super::lock::FILE_ATTRIBUTE_REPARSE_POINT;
use super::manifest::remove_manifest;
use super::naming::{is_build_name, is_legacy_entry_name, is_snapshot_name, manifest_owner};
use std::io;
use std::os::windows::fs::MetadataExt;
use std::path::Path;

/// 构建完成后改名的尝试次数（杀毒软件可能短暂占着刚写完的文件）。
const RENAME_ATTEMPTS: u64 = 5;

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidInput)
}

/// 路径是真实目录（不是符号链接 / 联接点 / 文件）。
pub(super) fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| {
        metadata.is_dir()
            && !metadata.file_type().is_symlink()
            && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
    })
}

/// 删除缓存根下名为 `name` 的快照或构建目录（精确路径）；快照目录删掉后连同它的旁置清单。
/// 目录删不掉时清单留着（名字仍归它）。调用方必须先放掉该目录的锁。
pub(super) fn remove_entry_dir(cache_root: &Path, name: &str) -> io::Result<()> {
    let snapshot = is_snapshot_name(name);
    if !snapshot && !is_build_name(name) {
        return Err(invalid());
    }
    remove_child_dir(cache_root, name)?;
    if snapshot {
        remove_manifest(cache_root, name)?;
    }
    Ok(())
}

/// 删除 `root` 的直接子目录 `name`（整棵）。名字由调用方按形状校验；这里只保证不出 `root`、
/// 不跟随链接。
fn remove_child_dir(root: &Path, name: &str) -> io::Result<()> {
    let target = root.join(name);
    if target.parent() != Some(root) || !is_real_dir(&target) {
        return Err(invalid());
    }
    std::fs::remove_dir_all(&target)
}

/// 删除 `root` 的直接子文件 `name`；必须是普通文件（不是链接、不是目录）。
fn remove_child_file(root: &Path, name: &str) -> io::Result<()> {
    let target = root.join(name);
    let is_file = std::fs::symlink_metadata(&target).is_ok_and(|metadata| metadata.is_file());
    if target.parent() != Some(root) || !is_file {
        return Err(invalid());
    }
    std::fs::remove_file(&target)
}

/// 删除 `root` 下本功能建过的直接子项：快照与构建目录、快照清单；`legacy` 时也认升级前的旧形状。
/// 某项删不掉也继续删其余的，最后返回第一个错误。
fn remove_owned_children(root: &Path, legacy: bool) -> io::Result<()> {
    let mut first_error = None;
    for entry in std::fs::read_dir(root)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let removed = if is_snapshot_name(&name)
            || is_build_name(&name)
            || (legacy && is_legacy_entry_name(&name))
        {
            remove_child_dir(root, &name)
        } else if manifest_owner(&name).is_some() {
            remove_child_file(root, &name)
        } else {
            continue;
        };
        if let Err(error) = removed {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// storage reset 清理一个账号的缓存根（Q-94）：精确删除其中的快照、构建目录与快照清单，
/// 都删掉了才删 `.account`，最后非递归地删掉缓存根。调用方须先放掉该根上的锁。
pub(super) fn remove_account_dir(dir: &Path) -> io::Result<()> {
    if !is_real_dir(dir) {
        return Err(invalid());
    }
    remove_owned_children(dir, false)?;
    // `.account` 最后删：前面有删不掉的（还在运行的租约占着）就留着它，下次 reset 仍能按账号
    // 找到这个目录。
    remove_child_file(dir, ACCOUNT_MANIFEST)?;
    std::fs::remove_dir(dir)
}

/// 删除升级前 user_root 下的旧缓存根（Q-94）：删掉旧形状（`<32 位>` 快照、
/// `.building-<16 位>-<32 位>` 构建目录）与现行形状的直接子项，再非递归地删掉缓存根。
/// 没有旧缓存根返回 `Ok(false)`。调用方须先放掉旧根上的锁。
pub(super) fn remove_legacy_root(root: &Path) -> io::Result<bool> {
    match std::fs::symlink_metadata(root) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
        Ok(_) if !is_real_dir(root) => return Err(invalid()),
        Ok(_) => {}
    }
    remove_owned_children(root, true)?;
    std::fs::remove_dir(root)?;
    Ok(true)
}

/// 构建目录改名为正式快照名。目标已存在时不重试（gate 下已确认不存在，出现即异常）。
pub(super) fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 1;
    loop {
        match std::fs::rename(from, to) {
            Err(_) if attempt < RENAME_ATTEMPTS && !is_real_dir(to) => {
                std::thread::sleep(std::time::Duration::from_millis(20 * attempt));
                attempt += 1;
            }
            result => return result,
        }
    }
}

/// 缓存根就绪：按需创建，缓存根与其父目录（快照基目录 `ss`）都必须是真实目录。
pub(super) fn prepare_root(cache_root: &Path) -> io::Result<()> {
    std::fs::create_dir_all(cache_root)?;
    let parent_ok = cache_root.parent().is_some_and(is_real_dir);
    if !parent_ok || !is_real_dir(cache_root) {
        return Err(invalid());
    }
    Ok(())
}

/// 清理上次崩溃留下的构建临时目录，以及没有对应快照目录的孤立清单（清单先于改名落盘，
/// 中途崩溃会留下它）。只动名字合法的直接子项。返回清掉的个数。
pub(super) fn cleanup_partial_builds(cache_root: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(cache_root) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let cleaned = match manifest_owner(&name) {
            Some(owner) if std::fs::symlink_metadata(cache_root.join(owner)).is_err() => {
                remove_child_file(cache_root, &name)
            }
            Some(_) => continue,
            None if is_build_name(&name) => remove_entry_dir(cache_root, &name),
            None => continue,
        };
        match cleaned {
            Ok(()) => removed += 1,
            Err(error) => {
                tracing::warn!(%error, "failed to remove partial skill snapshot build");
            }
        }
    }
    removed
}

/// 磁盘上已有、尚未加锁的快照（上次运行留下的）：名字与占用字节数。
///
/// 只统计大小用于淘汰记账（不跟随链接、不读内容）；能否复用要等加锁后的全量校验决定。
pub(super) fn scan_cold(cache_root: &Path) -> Vec<(String, u64)> {
    let Ok(entries) = std::fs::read_dir(cache_root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            (is_snapshot_name(&name) && is_real_dir(&path)).then(|| (name, tree_bytes(&path)))
        })
        .collect()
}

fn tree_bytes(root: &Path) -> u64 {
    let mut total = 0_u64;
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() && !kind.is_symlink() {
                pending.push(entry.path());
            } else if let Ok(metadata) = entry.metadata() {
                total = total.saturating_add(metadata.len());
            }
        }
    }
    total
}
