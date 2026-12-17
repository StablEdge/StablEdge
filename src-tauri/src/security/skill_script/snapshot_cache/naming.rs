//! 缓存根下各类条目的命名（仅 Windows，Q-87 / Q-94）。删除只认这里列出的形状。
//!
//! - 快照目录 `<h12>`：dir_hash 的前 12 位小写十六进制；被别的内容或别的账号占着时依次换
//!   `<h12>-1` … `<h12>-15`（[`MAX_NAME_SUFFIX`]）。12 位只为缩短路径，不承担防碰撞：
//!   旁置清单记完整 dir_hash，接管前全量比对。
//! - 快照清单 `<快照名>.manifest`（见 `manifest`）。
//! - 构建临时目录 `.building-<h12>-<32 位随机>`。
//! - 升级前的旧形状（Q-94 之前，缓存根在 user_root 下）：快照 `<32 位十六进制>`、构建目录
//!   `.building-<16 位>-<32 位>`，只在升级清理时认。

use super::{is_dir_hash, BUILD_DIR_PREFIX, SNAPSHOT_NAME_HEX};

/// 名字被占时依次尝试的后缀上限：`<stem>-1` … `<stem>-15`。账号目录与快照目录共用。
pub(super) const MAX_NAME_SUFFIX: u32 = 15;
/// 构建临时目录名里随机段（uuid simple）的长度。
const BUILD_NONCE_HEX: usize = 32;
/// 快照旁置清单的扩展名。
const MANIFEST_SUFFIX: &str = ".manifest";
/// 升级前的快照目录名长度（dir_hash 前 32 位）。
const LEGACY_SNAPSHOT_HEX: usize = 32;
/// 升级前构建临时目录名里取自 dir_hash 的前缀长度。
const LEGACY_BUILD_HASH_HEX: usize = 16;

pub(super) fn is_lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// `<stem>`、`<stem>-1` … `<stem>-15`，按尝试顺序排列。
pub(super) fn suffixed_names(stem: &str) -> impl Iterator<Item = String> + '_ {
    std::iter::once(stem.to_owned())
        .chain((1..=MAX_NAME_SUFFIX).map(move |suffix| format!("{stem}-{suffix}")))
}

/// 名字是 `len` 位小写十六进制，或其后跟 `-1` … `-15`（不接受前导零等别的写法）。
pub(super) fn is_suffixed_name(name: &str, len: usize) -> bool {
    match name.split_once('-') {
        None => is_lower_hex(name, len),
        Some((stem, suffix)) => {
            is_lower_hex(stem, len)
                && (1..=MAX_NAME_SUFFIX).any(|candidate| candidate.to_string() == suffix)
        }
    }
}

/// dir_hash 对应的候选快照名（按尝试顺序）；不是 64 位小写十六进制时返回 `None`。
pub(super) fn snapshot_names(dir_hash: &str) -> Option<Vec<String>> {
    is_dir_hash(dir_hash).then(|| suffixed_names(&dir_hash[..SNAPSHOT_NAME_HEX]).collect())
}

pub(super) fn is_snapshot_name(name: &str) -> bool {
    is_suffixed_name(name, SNAPSHOT_NAME_HEX)
}

/// 构建临时目录名：取快照名里的 12 位哈希段，再接一段随机数，同名并发构建互不相撞。
pub(super) fn build_dir_name(snapshot: &str) -> String {
    format!(
        "{BUILD_DIR_PREFIX}{}-{}",
        &snapshot[..SNAPSHOT_NAME_HEX],
        uuid::Uuid::new_v4().simple()
    )
}

pub(super) fn is_build_name(name: &str) -> bool {
    is_build_name_with(name, SNAPSHOT_NAME_HEX)
}

fn is_build_name_with(name: &str, hash_len: usize) -> bool {
    name.strip_prefix(BUILD_DIR_PREFIX)
        .and_then(|rest| rest.split_once('-'))
        .is_some_and(|(hash, nonce)| {
            is_lower_hex(hash, hash_len) && is_lower_hex(nonce, BUILD_NONCE_HEX)
        })
}

/// 快照旁置清单的文件名。
pub(super) fn manifest_name(snapshot: &str) -> String {
    format!("{snapshot}{MANIFEST_SUFFIX}")
}

/// `<快照名>.manifest` → 快照名；不是本功能的清单名返回 `None`。
pub(super) fn manifest_owner(name: &str) -> Option<&str> {
    name.strip_suffix(MANIFEST_SUFFIX)
        .filter(|stem| is_snapshot_name(stem))
}

/// 升级前旧缓存根里本功能建过的目录：旧快照或旧构建目录。
pub(super) fn is_legacy_entry_name(name: &str) -> bool {
    is_lower_hex(name, LEGACY_SNAPSHOT_HEX) || is_build_name_with(name, LEGACY_BUILD_HASH_HEX)
}
