//! 快照旁置清单与账号清单的读写（仅 Windows，Q-94）。
//!
//! 快照目录名只取 dir_hash 前 12 位、账号目录名只取账号键的 8 位短哈希，都会撞。两份清单记完整值：
//!
//! - `<快照名>.manifest`：完整 64 位 dir_hash 与完整账号键。接管磁盘上的快照前全量比对，对不上就算
//!   未命中、换下一个名字。
//! - 账号目录里的 `.account`：完整账号键（见 `location`）。
//!
//! 清单只用来认领名字，不是信任依据：接管时照旧先锁、再通过锁句柄全量校验哈希。

use super::location::SnapshotAccount;
use super::naming::manifest_name;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::io;
use std::path::Path;

/// 清单的读取上限；超出按损坏处理（两种清单正常都只有百来字节）。
const MAX_MANIFEST_BYTES: u64 = 4096;

/// 一份快照的身份。
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Manifest {
    pub(super) dir_hash: String,
    /// 缓存根 `.account` 里记的账号；缓存根没有 `.account` 时为 `None`（只在直接给缓存根的测试里出现）。
    pub(super) account: Option<SnapshotAccount>,
}

impl Manifest {
    /// 清单是否正好属于这份内容、这个账号。
    pub(super) fn matches(&self, dir_hash: &str, account: Option<&SnapshotAccount>) -> bool {
        self.dir_hash == dir_hash && self.account.as_ref() == account
    }
}

pub(super) fn write_manifest(
    cache_root: &Path,
    snapshot: &str,
    manifest: &Manifest,
) -> io::Result<()> {
    write_json(&cache_root.join(manifest_name(snapshot)), manifest)
}

pub(super) fn read_manifest(cache_root: &Path, snapshot: &str) -> Option<Manifest> {
    read_json(&cache_root.join(manifest_name(snapshot)))
}

/// 删除快照旁的清单；本来就没有不算错。
pub(super) fn remove_manifest(cache_root: &Path, snapshot: &str) -> io::Result<()> {
    match std::fs::remove_file(cache_root.join(manifest_name(snapshot))) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// 读一份小 JSON：必须是普通文件（不跟随链接）、不超过上限、能解析，否则返回 `None`。
pub(super) fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub(super) fn write_json<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    let bytes = serde_json::to_vec(value).map_err(io::Error::other)?;
    std::fs::write(path, bytes)
}
