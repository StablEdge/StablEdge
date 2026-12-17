//! 版本列表：单个对话内的列表，以及编辑器用的「按文件跨对话」聚合列表。

use std::path::{Path, PathBuf};

use super::constants::{METADATA_FILE_EXT, OFFICE_VERSIONS_SUBDIR, VERSION_METADATA_SUBDIR};
use super::{version_dir_for, version_key_hash, OfficeVersionRecord};
use crate::state::paths::CACHE;

pub fn list_versions(
    user_root: &Path,
    thread_id: &str,
    path: &str,
) -> Result<Vec<OfficeVersionRecord>, String> {
    let dir = version_dir_for(user_root, thread_id, &PathBuf::from(path));
    let mut records = read_records(&dir.join(VERSION_METADATA_SUBDIR), true)?;
    sort_newest_first(&mut records);
    Ok(records)
}

/// 同一个文件在所有对话（含人工保存的 `office-manual`）下的版本，按时间倒序合并。
///
/// 每条记录自带 `thread_id`，恢复时按记录里的对话定位快照。某个对话目录里的元数据
/// 损坏只跳过该条，不影响其它对话的版本。
pub fn list_all_versions(user_root: &Path, path: &str) -> Result<Vec<OfficeVersionRecord>, String> {
    let root = user_root.join(CACHE).join(OFFICE_VERSIONS_SUBDIR);
    if !root.exists() {
        return Ok(Vec::new());
    }
    let key = version_key_hash(&PathBuf::from(path));
    let mut records = Vec::new();
    for entry in std::fs::read_dir(&root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let metadata_dir = entry.path().join(&key).join(VERSION_METADATA_SUBDIR);
        records.extend(read_records(&metadata_dir, false)?);
    }
    sort_newest_first(&mut records);
    Ok(records)
}

pub(super) fn read_records(
    metadata_dir: &Path,
    strict: bool,
) -> Result<Vec<OfficeVersionRecord>, String> {
    if !metadata_dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut records = Vec::new();
    for entry in std::fs::read_dir(metadata_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.path().extension().and_then(|ext| ext.to_str()) != Some(METADATA_FILE_EXT) {
            continue;
        }
        let parsed = std::fs::read(entry.path())
            .map_err(|e| e.to_string())
            .and_then(|bytes| {
                serde_json::from_slice::<OfficeVersionRecord>(&bytes).map_err(|e| e.to_string())
            });
        match parsed {
            Ok(record) => records.push(record),
            Err(e) if strict => return Err(e),
            Err(e) => {
                tracing::warn!(target: "office_version", "skip unreadable version metadata: {e}")
            }
        }
    }
    Ok(records)
}

fn sort_newest_first(records: &mut [OfficeVersionRecord]) {
    records.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
}
