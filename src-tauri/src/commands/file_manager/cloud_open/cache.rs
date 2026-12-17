//! 云盘下载后打开的本机缓存（方案 §3.7）。
//!
//! 布局：`<user_root>/cache/cloud-open/<object_uuid>/<文件名>`，元数据放在同级的
//! `<object_uuid>.json`（不放进对象目录，「在文件夹中显示」时目录里只有文件本身）。
//!
//! - 复用：元数据里的版本（服务端 `updated_at` + 大小）没变、文件还在，就直接打开；
//! - 回收：总量超过上限时按最近使用时间（LRU）整对象删除；启动时删 7 天没用过的和
//!   没有元数据的残留（上次中断的下载）；退出时不删（外部程序可能还开着文件）。

use crate::state::paths;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// `<user_root>/cache/` 下的目录段（`registry_compact.rs` 的 `user.cloud_open_cache`）。
pub(super) const CLOUD_OPEN_DIR: &str = "cloud-open";
const META_EXT: &str = "json";
/// 下载中的临时文件后缀。
pub(super) const PART_SUFFIX: &str = ".part";
/// 文件名长度上限（字符），超出时截断主名、保留扩展名。
const MAX_NAME_CHARS: usize = 120;
const FALLBACK_NAME: &str = "file";
/// Windows 文件名里不允许的字符。
const INVALID_NAME_CHARS: &[char] = &['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
/// Windows 保留设备名（不区分大小写、与扩展名无关）。
const RESERVED_STEMS: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];
const OBJECT_UUID_HEX_LEN: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CacheMeta {
    pub file_name: String,
    /// 服务端版本：`updated_at|size_bytes`。
    pub revision: String,
    pub size_bytes: u64,
    pub last_used_ms: i64,
}

pub(super) fn cache_root(user_root: &Path) -> PathBuf {
    user_root.join(paths::CACHE).join(CLOUD_OPEN_DIR)
}

pub(super) fn object_dir(root: &Path, uuid: &str) -> PathBuf {
    root.join(uuid)
}

fn meta_path(root: &Path, uuid: &str) -> PathBuf {
    root.join(format!("{uuid}.{META_EXT}"))
}

/// 云盘对象 UUID → 32 位小写十六进制（也接受带连字符的写法）；其它形状返回 `None`，
/// 保证它只能作为一级目录名，不能带出路径。
pub(crate) fn normalize_object_uuid(raw: &str) -> Option<String> {
    let hex: String = raw.trim().chars().filter(|c| *c != '-').collect();
    (hex.len() == OBJECT_UUID_HEX_LEN && hex.chars().all(|c| c.is_ascii_hexdigit()))
        .then(|| hex.to_ascii_lowercase())
}

/// 服务端文件名 → 本机安全文件名：去掉路径部分与非法字符、规避保留名、限制长度。
pub(crate) fn safe_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || INVALID_NAME_CHARS.contains(&c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() || trimmed.chars().all(|c| c == '.') {
        return FALLBACK_NAME.to_string();
    }
    let (stem, ext) = match trimmed.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, Some(ext)),
        _ => (trimmed, None),
    };
    let stem_lower = stem.to_ascii_lowercase();
    let stem = if RESERVED_STEMS.contains(&stem_lower.as_str()) {
        format!("_{stem}")
    } else {
        stem.to_string()
    };
    let ext_chars = ext.map_or(0, |e| e.chars().count() + 1);
    let keep = MAX_NAME_CHARS.saturating_sub(ext_chars).max(1);
    let stem: String = stem.chars().take(keep).collect();
    match ext {
        Some(ext) => format!("{stem}.{ext}"),
        None => stem,
    }
}

pub(super) fn read_meta(root: &Path, uuid: &str) -> Option<CacheMeta> {
    let raw = std::fs::read(meta_path(root, uuid)).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn write_meta(root: &Path, uuid: &str, meta: &CacheMeta) -> std::io::Result<()> {
    let raw = serde_json::to_vec(meta).map_err(std::io::Error::other)?;
    std::fs::write(meta_path(root, uuid), raw)
}

/// 命中缓存：版本一致且文件完整时返回路径，并刷新最近使用时间。
pub(super) fn lookup(root: &Path, uuid: &str, revision: &str, now_ms: i64) -> Option<PathBuf> {
    let mut meta = read_meta(root, uuid)?;
    if meta.revision != revision {
        return None;
    }
    let file = object_dir(root, uuid).join(&meta.file_name);
    let len = std::fs::metadata(&file).ok().filter(|m| m.is_file())?.len();
    if len != meta.size_bytes {
        return None;
    }
    meta.last_used_ms = now_ms;
    let _ = write_meta(root, uuid, &meta);
    Some(file)
}

/// 下载完成后落位：删掉该对象目录里的旧版本，把临时文件改名为正式文件并写元数据。
pub(super) fn commit(
    root: &Path,
    uuid: &str,
    part: &Path,
    file_name: &str,
    revision: &str,
    now_ms: i64,
) -> std::io::Result<PathBuf> {
    let dir = object_dir(root, uuid);
    for entry in std::fs::read_dir(&dir)?.flatten() {
        let path = entry.path();
        if path != part {
            let _ = remove_path(&path);
        }
    }
    let target = dir.join(file_name);
    std::fs::rename(part, &target)?;
    let size_bytes = std::fs::metadata(&target)?.len();
    let meta = CacheMeta {
        file_name: file_name.to_string(),
        revision: revision.to_string(),
        size_bytes,
        last_used_ms: now_ms,
    };
    write_meta(root, uuid, &meta)?;
    Ok(target)
}

fn remove_path(path: &Path) -> std::io::Result<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    }
}

pub(super) fn remove_object(root: &Path, uuid: &str) {
    let _ = std::fs::remove_dir_all(object_dir(root, uuid));
    let _ = std::fs::remove_file(meta_path(root, uuid));
}

fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.metadata() {
            Ok(meta) if meta.is_dir() => dir_size(&entry.path()),
            Ok(meta) => meta.len(),
            Err(_) => 0,
        })
        .sum()
}

/// 缓存里的对象：(uuid, 元数据, 占用字节)。没有元数据的目录记为 `None`。
fn objects(root: &Path) -> Vec<(String, Option<CacheMeta>, u64)> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| {
            let uuid = normalize_object_uuid(&entry.file_name().to_string_lossy())?;
            let meta = read_meta(root, &uuid);
            Some((uuid, meta, dir_size(&entry.path())))
        })
        .collect()
}

/// 总量超过 `max_total` 时，从最久没用的对象开始删，`keep` 里的不删（刚打开的对象加上
/// 还有活预览 token 的对象）。返回删掉的对象数。
pub(super) fn evict_lru(root: &Path, keep: &[String], max_total: u64) -> usize {
    let mut all = objects(root);
    let mut total: u64 = all.iter().map(|(_, _, size)| size).sum();
    all.sort_by_key(|(_, meta, _)| meta.as_ref().map_or(i64::MIN, |m| m.last_used_ms));
    let mut removed = 0;
    for (uuid, _, size) in all {
        if total <= max_total {
            break;
        }
        if keep.contains(&uuid) {
            continue;
        }
        remove_object(root, &uuid);
        total = total.saturating_sub(size);
        removed += 1;
    }
    removed
}

/// 启动时清理：删掉超过 `stale_ms` 没用过的对象、没有元数据的残留目录和孤立的元数据。
pub(super) fn prune_stale(root: &Path, now_ms: i64, stale_ms: i64) -> usize {
    let mut removed = 0;
    for (uuid, meta, _) in objects(root) {
        let stale = meta.is_none_or(|m| now_ms.saturating_sub(m.last_used_ms) > stale_ms);
        if stale {
            remove_object(root, &uuid);
            removed += 1;
        }
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return removed;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let orphan_meta = path.extension().is_some_and(|e| e == META_EXT)
            && path
                .file_stem()
                .and_then(|stem| normalize_object_uuid(&stem.to_string_lossy()))
                .is_some_and(|uuid| !object_dir(root, &uuid).is_dir());
        if orphan_meta {
            let _ = std::fs::remove_file(&path);
        }
    }
    removed
}
