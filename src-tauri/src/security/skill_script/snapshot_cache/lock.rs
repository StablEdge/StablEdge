//! 快照句柄锁（仅 Windows，Q-87）。
//!
//! 快照里的每个目录和文件都由宿主以 `FILE_SHARE_READ`（不带 `WRITE` / `DELETE`）打开并
//! 一直持有。Windows 共享模式由内核按文件对象强制，对所有进程生效：
//!
//! - 文件：任何人以写 / 追加 / 截断方式打开都会共享冲突；删除和改名需要 `DELETE`
//!   访问，也会冲突。内容因此在持锁期间固定，校验读到的就是之后沙箱读到的字节。
//! - 目录：删除、改名需要 `DELETE`；把文件移入或硬链接进来要以写访问打开目标目录，
//!   都会冲突。持有子项句柄的目录（及其祖先）也无法被改名。
//! - 共享模式拦不住在目录里**新建**文件（新建不检查父目录的共享模式），所以另记一份
//!   目录清单，复用前、运行后用 [`LockedTree::intact`] 核对（只列目录、不读内容）。
//!
//! 句柄带 `FILE_FLAG_OPEN_REPARSE_POINT` 打开，碰到符号链接 / 联接点不跟随，按属性拒绝。

use super::build::SnapshotLimits;
use crate::commands::skills::db::{dir_hash_rel, update_dir_hash_stream};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, Seek, SeekFrom};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
pub(super) const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;

/// 锁定失败的原因：结构不合法（含链接、超限）与 IO 错误分开，便于决定丢弃还是报错。
#[derive(Debug)]
pub(super) enum LockError {
    Invalid,
    TooLarge,
    Io,
}

impl From<io::Error> for LockError {
    fn from(_: io::Error) -> Self {
        Self::Io
    }
}

/// 一棵已加锁的快照：句柄全程持有，drop 即放锁。
#[derive(Debug)]
pub(super) struct LockedTree {
    root: PathBuf,
    directories: Vec<File>,
    /// 按 `dir_hash_rel` 升序，与目录哈希的喂入顺序一致。
    files: Vec<(String, File)>,
    /// 加锁时的完整清单（目录项以 `/` 结尾），升序。
    listing: Vec<String>,
    bytes: u64,
}

/// 以只读 + `FILE_SHARE_READ` 打开；目录需要 `FILE_FLAG_BACKUP_SEMANTICS`。
pub(super) fn open_shared_read(path: &Path, directory: bool) -> io::Result<File> {
    open_with_share(path, directory, FILE_SHARE_READ)
}

/// 缓存根句柄：允许读写共享（自己要在里面建目录、改名），不带 `FILE_SHARE_DELETE`，
/// 持有期间缓存根及其祖先不能被删除或改名替换。
pub(super) fn open_cache_root(path: &Path) -> io::Result<File> {
    let handle = open_with_share(path, true, FILE_SHARE_READ | FILE_SHARE_WRITE)?;
    check_kind(&handle, true).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    Ok(handle)
}

fn open_with_share(path: &Path, directory: bool, share: u32) -> io::Result<File> {
    let mut flags = FILE_FLAG_OPEN_REPARSE_POINT;
    if directory {
        flags |= FILE_FLAG_BACKUP_SEMANTICS;
    }
    OpenOptions::new()
        .read(true)
        .share_mode(share)
        .custom_flags(flags)
        .open(path)
}

/// 句柄指向的对象必须是期望的类型且不是重解析点；返回文件长度。
fn check_kind(handle: &File, directory: bool) -> Result<u64, LockError> {
    let metadata = handle.metadata()?;
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || metadata.is_dir() != directory
        || (!directory && !metadata.is_file())
    {
        return Err(LockError::Invalid);
    }
    Ok(metadata.len())
}

/// 先锁后看：自上而下逐级打开目录句柄，再列目录、锁子项。目录被锁住后既不能改名
/// 也不能被移入新项，所以列出来的就是之后要校验和使用的那一份。
pub(super) fn lock_tree(root: &Path, limits: SnapshotLimits) -> Result<LockedTree, LockError> {
    let root_handle = open_shared_read(root, true)?;
    check_kind(&root_handle, true)?;
    let canonical = root.canonicalize()?;
    let mut tree = LockedTree {
        root: canonical,
        directories: vec![root_handle],
        files: Vec::new(),
        listing: Vec::new(),
        bytes: 0,
    };
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(&directory)? {
            let entry = entry?;
            let path = entry.path();
            let rel = dir_hash_rel(root, &path);
            let kind = entry.file_type()?;
            if kind.is_symlink() {
                return Err(LockError::Invalid);
            }
            if kind.is_dir() {
                let handle = open_shared_read(&path, true)?;
                check_kind(&handle, true)?;
                tree.directories.push(handle);
                if tree.directories.len() > limits.max_files.saturating_add(1) {
                    return Err(LockError::TooLarge);
                }
                tree.listing.push(format!("{rel}/"));
                pending.push(path);
            } else if kind.is_file() {
                let handle = open_shared_read(&path, false)?;
                let len = check_kind(&handle, false)?;
                tree.bytes = tree.bytes.saturating_add(len);
                if tree.files.len() >= limits.max_files
                    || len > limits.max_single_file_bytes
                    || tree.bytes > limits.max_total_bytes
                {
                    return Err(LockError::TooLarge);
                }
                tree.listing.push(rel.clone());
                tree.files.push((rel, handle));
            } else {
                return Err(LockError::Invalid);
            }
        }
    }
    tree.files.sort_by(|a, b| a.0.cmp(&b.0));
    tree.listing.sort();
    Ok(tree)
}

impl LockedTree {
    /// canonical 快照根，交给沙箱只读挂载。
    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    pub(super) fn bytes(&self) -> u64 {
        self.bytes
    }

    pub(super) fn handle_count(&self) -> usize {
        self.directories.len() + self.files.len()
    }

    /// 通过持有的锁句柄本身流式重算目录哈希（只读不复制），与 `compute_dir_hash` 同口径。
    /// 读的是被锁住的那个文件对象，校验通过即证明之后沙箱读到的就是这些字节。
    pub(super) fn verify_hash(&self, expected: &str) -> io::Result<bool> {
        let mut hasher = Sha256::new();
        for (rel, handle) in &self.files {
            let mut reader: &File = handle;
            reader.seek(SeekFrom::Start(0))?;
            update_dir_hash_stream(&mut hasher, rel, &mut reader)?;
        }
        Ok(format!("{:x}", hasher.finalize()) == expected)
    }

    /// 目录清单与加锁时一致（只列目录、不读文件内容）。共享模式拦不住新建文件，
    /// 复用前和运行后各核对一次；出现多余项或链接即判定被动过。
    pub(super) fn intact(&self) -> bool {
        let mut current = Vec::with_capacity(self.listing.len());
        let mut pending = vec![self.root.clone()];
        while let Some(directory) = pending.pop() {
            let Ok(entries) = std::fs::read_dir(&directory) else {
                return false;
            };
            for entry in entries {
                let Ok(entry) = entry else {
                    return false;
                };
                let Ok(kind) = entry.file_type() else {
                    return false;
                };
                let path = entry.path();
                let rel = dir_hash_rel(&self.root, &path);
                if kind.is_symlink() {
                    return false;
                }
                if kind.is_dir() {
                    current.push(format!("{rel}/"));
                    pending.push(path);
                } else {
                    current.push(rel);
                }
                if current.len() > self.listing.len() {
                    return false;
                }
            }
        }
        current.sort();
        current == self.listing
    }
}
