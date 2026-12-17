//! 按应用批次撤销：宿主一次性写进工作区的一批文件（`integration_apply`）各留一份「这批写入之前」的快照。
//!
//! 文件已有本对话的基线时（主 Agent 之前改过它），整文件撤销会连主 Agent 的改动一起回滚；
//! 按批次撤销只退回这一批写入，主 Agent 的改动留着。快照放在文件副本目录里
//! （`batch-<id>.snap` / `batch-<id>.new`），批次的标签与时间在对话目录的 `batches/<id>.json`。

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::changes::{classify, forget, read_entries, record_baseline, sides, thread_dir, Entry};
use super::constants::{
    BATCHES_DIR, BATCH_CREATED_EXT, BATCH_FILE_PREFIX, BATCH_MANIFEST_EXT, BATCH_SNAPSHOT_EXT,
};
use super::{cache_dir_for, EditUndoResponse};

#[derive(Debug, Clone, Serialize, Deserialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditBatch {
    pub id: String,
    pub label: String,
    pub created_at_ms: i64,
    /// 这批写入里还能按批次撤销的文件（与改动列表里的路径写法一致）。
    #[serde(default)]
    pub paths: Vec<String>,
}

fn snapshot_name(batch_id: &str, ext: &str) -> String {
    format!("{BATCH_FILE_PREFIX}{batch_id}{ext}")
}

fn valid_id(batch_id: &str) -> bool {
    !batch_id.is_empty()
        && batch_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// 写入前：照常记对话基线，另记这一批写入之前的内容（或「之前不存在」）。
pub fn snapshot_for_batch(
    user_root: &Path,
    thread_id: &str,
    batch_id: &str,
    target: &Path,
) -> std::io::Result<()> {
    let prior = super::current_content(target)?;
    snapshot_for_batch_from(user_root, thread_id, batch_id, target, prior.as_deref())
}

/// 同 [`snapshot_for_batch`]，但文件已经写过、写前内容由调用方保存（`None` = 写前不存在）。
/// `integration_apply(commit=true)` 提交失败又回滚不了时，用它把这批写入补登记进「本对话改动」。
pub fn snapshot_for_batch_from(
    user_root: &Path,
    thread_id: &str,
    batch_id: &str,
    target: &Path,
    prior: Option<&[u8]>,
) -> std::io::Result<()> {
    if !valid_id(batch_id) {
        return Err(std::io::Error::other("invalid batch id"));
    }
    let dir = cache_dir_for(user_root, thread_id, target);
    let recorded = record_baseline(&dir, target, || Ok(prior.map(<[u8]>::to_vec)));
    super::pending_index::note_entry(&dir);
    recorded?;
    let snap = dir.join(snapshot_name(batch_id, BATCH_SNAPSHOT_EXT));
    let created = dir.join(snapshot_name(batch_id, BATCH_CREATED_EXT));
    if snap.exists() || created.exists() {
        return Ok(());
    }
    match prior {
        Some(bytes) => std::fs::write(snap, bytes),
        None => std::fs::write(created, b""),
    }
}

/// 写完一批后登记标签（批次列表与撤销按钮的文案）。
pub fn record_batch(user_root: &Path, thread_id: &str, batch: &EditBatch) -> std::io::Result<()> {
    if !valid_id(&batch.id) {
        return Err(std::io::Error::other("invalid batch id"));
    }
    let dir = thread_dir(user_root, thread_id).join(BATCHES_DIR);
    std::fs::create_dir_all(&dir)?;
    let manifest = EditBatch {
        paths: Vec::new(),
        ..batch.clone()
    };
    std::fs::write(
        dir.join(format!("{}.{BATCH_MANIFEST_EXT}", batch.id)),
        serde_json::to_vec(&manifest)?,
    )
}

fn batch_snapshot(entry: &Entry, batch_id: &str) -> Option<(bool, std::path::PathBuf)> {
    let snap = entry.dir.join(snapshot_name(batch_id, BATCH_SNAPSHOT_EXT));
    if snap.exists() {
        return Some((false, snap));
    }
    let created = entry.dir.join(snapshot_name(batch_id, BATCH_CREATED_EXT));
    created.exists().then_some((true, created))
}

/// 本对话还能撤销的应用批次，按时间先后。已经没有文件可撤的批次顺手清掉。
pub fn list_batches(user_root: &Path, thread_id: &str) -> Vec<EditBatch> {
    let dir = thread_dir(user_root, thread_id).join(BATCHES_DIR);
    let Ok(files) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let manifests: Vec<_> = files.flatten().collect();
    if manifests.is_empty() {
        return Vec::new();
    }
    let mut paths_by_batch = batch_paths_by_id(&read_entries(user_root, thread_id));
    let mut batches: Vec<EditBatch> = manifests
        .into_iter()
        .filter_map(|file| {
            let bytes = std::fs::read(file.path()).ok()?;
            let mut batch: EditBatch = serde_json::from_slice(&bytes).ok()?;
            batch.paths = paths_by_batch.remove(&batch.id).unwrap_or_default();
            if batch.paths.is_empty() {
                let _ = std::fs::remove_file(file.path());
                return None;
            }
            Some(batch)
        })
        .collect();
    batches.sort_by_key(|batch| batch.created_at_ms);
    batches
}

/// 每个副本目录只列一次，收齐「批次 id → 留有该批快照的路径」（按改动列表顺序）。
/// 原先按「批次 × 条目 × 2 次 exists」查，几千条、几十批的大对话每次刷新要几十万次 stat
/// （11-28 Internal CPU 阵发）。
fn batch_paths_by_id(entries: &[Entry]) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for entry in entries {
        let Ok(files) = std::fs::read_dir(&entry.dir) else {
            continue;
        };
        let mut ids: Vec<String> = files
            .flatten()
            .filter_map(|file| batch_id_of(&file.file_name().to_string_lossy()).map(str::to_owned))
            .collect();
        ids.sort_unstable();
        ids.dedup();
        for id in ids {
            out.entry(id).or_default().push(entry.path.clone());
        }
    }
    out
}

/// `batch-<id>.snap` / `batch-<id>.new` → `<id>`；其他文件为 `None`。
fn batch_id_of(file_name: &str) -> Option<&str> {
    let rest = file_name.strip_prefix(BATCH_FILE_PREFIX)?;
    rest.strip_suffix(BATCH_SNAPSHOT_EXT)
        .or_else(|| rest.strip_suffix(BATCH_CREATED_EXT))
}

fn restore(entry: &Entry, created: bool, snapshot: &Path) -> std::io::Result<()> {
    let target = Path::new(&entry.path);
    if created {
        return match std::fs::remove_file(target) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(snapshot, target).map(drop)
}

/// 撤销一个批次（`paths` 为 `None` 时整批）：文件退回这批写入之前；退回后与对话基线一致的，
/// 从改动列表里消失。批次之后对同一文件的改动会一起退掉。
pub fn undo_batch(
    user_root: &Path,
    thread_id: &str,
    batch_id: &str,
    paths: Option<&[String]>,
    may_write: impl Fn(&str) -> bool,
) -> EditUndoResponse {
    let mut out = EditUndoResponse::default();
    if !valid_id(batch_id) {
        return out;
    }
    for entry in read_entries(user_root, thread_id) {
        if paths.is_some_and(|p| !p.iter().any(|x| x == &entry.path)) {
            continue;
        }
        let Some((created, snapshot)) = batch_snapshot(&entry, batch_id) else {
            continue;
        };
        if !may_write(&entry.path) || restore(&entry, created, &snapshot).is_err() {
            out.failed.push(entry.path.clone());
            continue;
        }
        let _ = std::fs::remove_file(&snapshot);
        // fs::copy 沿用快照的修改时间，目标文件的指纹可能落回旧值。
        super::change_cache::forget(&entry.dir);
        let unchanged = sides(&entry)
            .map(|(base, cur)| classify(&entry, &base, cur.as_deref()).is_none())
            .unwrap_or(false);
        if unchanged {
            forget(&entry);
        }
        out.restored += 1;
    }
    out
}

/// 文件副本目录里所有批次快照（整文件保留 / 撤销时一并清掉）。
pub(super) fn forget_snapshots(dir: &Path) {
    let Ok(files) = std::fs::read_dir(dir) else {
        return;
    };
    for file in files.flatten() {
        if file
            .file_name()
            .to_string_lossy()
            .starts_with(BATCH_FILE_PREFIX)
        {
            let _ = std::fs::remove_file(file.path());
        }
    }
}

#[cfg(test)]
#[path = "batches_tests.rs"]
mod tests;
