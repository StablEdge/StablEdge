//! Office document version snapshots.
//!
//! This domain records binary Office file versions for `.docx`, `.xlsx`, and
//! `.pptx` without trying to produce a text diff. It is intentionally separate
//! from `edit_cache`: that domain means "cancel current agent edit", while this
//! one is a user-facing version history with tool provenance metadata.

mod baseline;
#[cfg(test)]
mod baseline_tests;
pub mod codes;
mod constants;
mod listing;
#[cfg(test)]
mod listing_restore_tests;
mod prune;
mod restore;
#[cfg(test)]
mod tests;

pub use baseline::record_pre_write_baseline;
pub use listing::{list_all_versions, list_versions};
pub use restore::restore_version;

use prune::prune_versions;

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;

use crate::state::paths::CACHE;
use constants::{
    DEFAULT_MAX_OFFICE_VERSIONS, FNV_OFFSET, FNV_PRIME, MAX_SHELL_OFFICE_SCAN_FILES,
    METADATA_FILE_EXT, OFFICE_EXTENSIONS, OFFICE_VERSIONS_SUBDIR, SHELL_EXECUTE_TOOL_NAME,
    SHELL_OFFICE_WRITE_ACTION_NAME, SNAPSHOT_FILE_EXT, VERSION_METADATA_SUBDIR,
    VERSION_SNAPSHOTS_SUBDIR,
};

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OfficeVersionRecordInput {
    pub path: String,
    pub thread_id: String,
    pub turn_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub tool_name: String,
    pub action_name: String,
    pub before_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OfficeVersionRecord {
    pub version_id: String,
    pub thread_id: String,
    pub turn_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub tool_name: String,
    pub action_name: String,
    pub path: String,
    pub ext: String,
    pub before_hash: Option<String>,
    pub after_hash: String,
    pub byte_size: u64,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OfficeVersionRestoreResponse {
    pub restored: bool,
    /// 覆盖前给当前内容拍的快照；当前内容与目标版本相同或文件不存在时为空。
    pub pre_restore_version_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OfficeFileSnapshot {
    pub path: PathBuf,
    pub hash: String,
}

pub fn is_office_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            let ext = ext.to_ascii_lowercase();
            OFFICE_EXTENSIONS.contains(&ext.as_str())
        })
        .unwrap_or(false)
}

pub fn content_hash(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 8192];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex_lower(&hasher.finalize()))
}

pub fn record_current_version(
    user_root: &Path,
    input: OfficeVersionRecordInput,
) -> Result<Option<OfficeVersionRecord>, String> {
    record_version(user_root, input, true)
}

/// `prune = false` 供恢复流程使用：裁剪推迟到覆盖完成后，避免删掉正要恢复的旧快照。
pub(super) fn record_version(
    user_root: &Path,
    input: OfficeVersionRecordInput,
    prune: bool,
) -> Result<Option<OfficeVersionRecord>, String> {
    let target = PathBuf::from(&input.path);
    if !target.exists() || !target.is_file() || !is_office_path(&target) {
        return Ok(None);
    }

    let after_hash = content_hash(&target).map_err(|e| format!("hash failed: {e}"))?;
    let byte_size = target
        .metadata()
        .map_err(|e| format!("metadata failed: {e}"))?
        .len();
    let created_at_ms = chrono::Utc::now().timestamp_millis();
    let version_id = next_version_id(user_root, &input.thread_id, &target, created_at_ms);
    let dir = version_dir_for(user_root, &input.thread_id, &target);
    let snapshots_dir = dir.join(VERSION_SNAPSHOTS_SUBDIR);
    let metadata_dir = dir.join(VERSION_METADATA_SUBDIR);
    std::fs::create_dir_all(&snapshots_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&metadata_dir).map_err(|e| e.to_string())?;

    let snapshot = snapshots_dir.join(format!("{version_id}.{SNAPSHOT_FILE_EXT}"));
    std::fs::copy(&target, &snapshot).map_err(|e| format!("copy snapshot failed: {e}"))?;

    let record = OfficeVersionRecord {
        version_id: version_id.clone(),
        thread_id: input.thread_id,
        turn_id: input.turn_id,
        tool_call_id: input.tool_call_id,
        tool_name: input.tool_name,
        action_name: input.action_name,
        path: input.path,
        ext: target
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase(),
        before_hash: input.before_hash,
        after_hash,
        byte_size,
        created_at_ms,
    };
    let metadata_path = metadata_dir.join(format!("{version_id}.{METADATA_FILE_EXT}"));
    let json = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
    File::create(metadata_path)
        .and_then(|mut file| file.write_all(&json))
        .map_err(|e| format!("write metadata failed: {e}"))?;
    if prune {
        prune_versions(&dir, DEFAULT_MAX_OFFICE_VERSIONS);
    }
    Ok(Some(record))
}

pub fn collect_shell_office_snapshots(cwd: &Path, command: &str) -> Vec<OfficeFileSnapshot> {
    let mut candidates = explicit_office_paths(cwd, command);
    if let Ok(entries) = std::fs::read_dir(cwd) {
        for entry in entries.flatten().take(MAX_SHELL_OFFICE_SCAN_FILES) {
            candidates.push(entry.path());
        }
    }
    candidates.sort();
    candidates.dedup();
    candidates
        .into_iter()
        .filter(|path| path.is_file() && is_office_path(path))
        .filter_map(|path| {
            content_hash(&path)
                .ok()
                .map(|hash| OfficeFileSnapshot { path, hash })
        })
        .collect()
}

pub fn record_changed_shell_versions(
    user_root: &Path,
    thread_id: &str,
    before: &[OfficeFileSnapshot],
    after: &[OfficeFileSnapshot],
) {
    for snapshot in after {
        let before_hash = before
            .iter()
            .find(|prev| same_path(&prev.path, &snapshot.path))
            .map(|prev| prev.hash.clone());
        if before_hash.as_deref() == Some(snapshot.hash.as_str()) {
            continue;
        }
        let path = snapshot.path.to_string_lossy().to_string();
        if let Err(e) = record_current_version(
            user_root,
            OfficeVersionRecordInput {
                path,
                thread_id: thread_id.to_string(),
                turn_id: None,
                tool_call_id: None,
                tool_name: SHELL_EXECUTE_TOOL_NAME.to_string(),
                action_name: SHELL_OFFICE_WRITE_ACTION_NAME.to_string(),
                before_hash,
            },
        ) {
            tracing::warn!(target: "office_version", "shell version record failed: {e}");
        }
    }
}

fn version_dir_for(user_root: &Path, thread_id: &str, source: &Path) -> PathBuf {
    user_root
        .join(CACHE)
        .join(OFFICE_VERSIONS_SUBDIR)
        .join(thread_id)
        .join(version_key_hash(source))
}

/// 版本目录里代表「这个文件」的那一级目录名，各对话共用同一个算法。
fn version_key_hash(source: &Path) -> String {
    path_hash(&version_key_path(source).to_string_lossy())
}

/// 文件存在时取规范路径；文件已被删掉时规范化上级目录再拼回文件名，
/// 否则 Windows 上 `\\?\` 前缀 / 短路径展开不一致，缺失文件会找不到自己的版本目录。
fn version_key_path(source: &Path) -> PathBuf {
    if let Ok(path) = source.canonicalize() {
        return path;
    }
    source
        .parent()
        .zip(source.file_name())
        .and_then(|(parent, name)| parent.canonicalize().ok().map(|dir| dir.join(name)))
        .unwrap_or_else(|| source.to_path_buf())
}

fn path_hash(s: &str) -> String {
    let mut hash = FNV_OFFSET;
    for byte in s.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    format!("{hash:016x}")
}

fn next_version_id(user_root: &Path, thread_id: &str, target: &Path, stamp: i64) -> String {
    let version_dir = version_dir_for(user_root, thread_id, target);
    // 版本号单调递增：裁剪留下的空号不复用，否则新版本会排到最旧、被下一次裁剪删掉。
    let latest = prune::list_ids(&version_dir)
        .iter()
        .filter_map(|id| id.parse::<i64>().ok())
        .max();
    let dir = version_dir.join(VERSION_SNAPSHOTS_SUBDIR);
    let mut candidate_stamp = latest.map_or(stamp, |latest| stamp.max(latest + 1));
    loop {
        let id = candidate_stamp.to_string();
        if !dir.join(format!("{id}.{SNAPSHOT_FILE_EXT}")).exists() {
            return id;
        }
        candidate_stamp += 1;
    }
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn explicit_office_paths(cwd: &Path, command: &str) -> Vec<PathBuf> {
    command
        .split_whitespace()
        .map(|token| token.trim_matches(|c| matches!(c, '\'' | '"' | ',' | ')' | '(')))
        .filter(|token| {
            OFFICE_EXTENSIONS
                .iter()
                .any(|ext| token.to_ascii_lowercase().contains(&format!(".{ext}")))
        })
        .map(|token| {
            let path = PathBuf::from(token);
            if path.is_absolute() {
                path
            } else {
                cwd.join(path)
            }
        })
        .filter(|path| path.starts_with(cwd))
        .collect()
}

fn same_path(left: &Path, right: &Path) -> bool {
    let left = left.canonicalize().unwrap_or_else(|_| left.to_path_buf());
    let right = right.canonicalize().unwrap_or_else(|_| right.to_path_buf());
    left == right
}
