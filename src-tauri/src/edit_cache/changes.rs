//! 对话级改动汇总：自上次"保留"以来，某个对话经安全网关写过哪些文件。
//!
//! 每个被写文件的副本目录里，首次写入时落一份基线（[`BASELINE_FILE`]，写前已存在）
//! 或新建标记（[`CREATED_MARKER`]，写前不存在），之后的写入不再覆盖它；"保留"
//! 清掉基线与标记，"撤销"把文件还原为基线（新建的直接删除）后同样清掉。
//! 当前内容与基线一致的条目不算改动，不出现在列表里。

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;
use specta::Type;

use super::constants::{
    BASELINE_FILE, CHURN_FILE, CREATED_MARKER, EDITS_SUBDIR, MAX_DIFF_BYTES, ORDER_FILE,
    ORIGIN_FILE,
};
use super::pending_index::read_origin;
use super::text_stats::{as_text, line_stats};
use crate::security::path_norm::external_string;
use crate::state::paths::CACHE;

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EditChangeKind {
    Created,
    Modified,
    Deleted,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditChange {
    pub path: String,
    pub kind: EditChangeKind,
    pub added: u32,
    pub removed: u32,
    /// 过程累计：每次写入"写前 → 写后"的增删行之和。中途写了又删的行在这里计入，
    /// 在 `added` / `removed`（基线 → 当前）里不计入。
    pub churn_added: u32,
    pub churn_removed: u32,
    /// 任一侧不是文本时为 `true`，此时不统计行数、不提供 diff。
    pub binary: bool,
}

#[derive(Debug, Clone, Copy, Default, Serialize, serde::Deserialize, PartialEq, Eq)]
pub(super) struct Churn {
    pub(super) added: u32,
    pub(super) removed: u32,
}

pub(super) fn read_churn(dir: &Path) -> Churn {
    std::fs::read(dir.join(CHURN_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// 写后钩子：把这次写入的增删行累加进本对话对该文件的记录。
///
/// 只在已有基线或新建标记（写前钩子成功记录过）时累加；任一侧不是文本则跳过。
pub(super) fn record_churn(dir: &Path, before: &[u8], after: &[u8]) -> std::io::Result<()> {
    if !dir.join(BASELINE_FILE).exists() && !dir.join(CREATED_MARKER).exists() {
        return Ok(());
    }
    let (Some(old), Some(new)) = (as_text(before), as_text(after)) else {
        return Ok(());
    };
    let (added, removed) = line_stats(old, new);
    let prev = read_churn(dir);
    let next = Churn {
        added: prev.added.saturating_add(added),
        removed: prev.removed.saturating_add(removed),
    };
    std::fs::write(dir.join(CHURN_FILE), serde_json::to_vec(&next)?)
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditChangeDiff {
    pub original: String,
    pub modified: String,
}

#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EditUndoResponse {
    pub restored: u32,
    /// 未能还原的路径（无权写回或 IO 失败），其基线保留以便重试。
    pub failed: Vec<String>,
}

/// 写前钩子：本对话首次写 `target` 时记下基线或新建标记，已有则不动。
/// `prior` 给出写前内容（`None` = 写前不存在），只在需要记录时才调用。
pub(super) fn record_baseline(
    dir: &Path,
    target: &Path,
    prior: impl FnOnce() -> std::io::Result<Option<Vec<u8>>>,
) -> std::io::Result<()> {
    if dir.join(BASELINE_FILE).exists() || dir.join(CREATED_MARKER).exists() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    super::order::record(dir)?;
    // 不用 fs::copy：它会沿用源文件的修改时间，而没有排序键的旧记录按基线落盘时间排序。
    match prior()? {
        Some(bytes) => std::fs::write(dir.join(BASELINE_FILE), bytes)?,
        None => std::fs::write(dir.join(CREATED_MARKER), b"")?,
    }
    std::fs::write(dir.join(ORIGIN_FILE), external_string(target))
}

pub(super) struct Entry {
    pub(super) dir: PathBuf,
    pub(super) path: String,
    pub(super) recorded_at: SystemTime,
    /// 列表先后（见 `order`），相同时按路径。
    pub(super) order: u64,
    created: bool,
}

pub(super) fn thread_dir(user_root: &Path, thread_id: &str) -> PathBuf {
    user_root.join(CACHE).join(EDITS_SUBDIR).join(thread_id)
}

/// 读一个副本目录的记录；没有基线 / 新建标记或缺原路径旁注时为 `None`。
pub(super) fn entry_at(dir: PathBuf) -> Option<Entry> {
    let created = dir.join(CREATED_MARKER).exists();
    let marker = dir.join(if created {
        CREATED_MARKER
    } else {
        BASELINE_FILE
    });
    let recorded_at = std::fs::metadata(&marker).and_then(|m| m.modified()).ok()?;
    let path = read_origin(&dir)?;
    let order = super::order::read(&dir, recorded_at);
    Some(Entry {
        dir,
        path,
        recorded_at,
        order,
        created,
    })
}

pub(super) fn read_entries(user_root: &Path, thread_id: &str) -> Vec<Entry> {
    let Ok(dirs) = std::fs::read_dir(thread_dir(user_root, thread_id)) else {
        return Vec::new();
    };
    let mut entries: Vec<Entry> = dirs.flatten().filter_map(|e| entry_at(e.path())).collect();
    entries.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.path.cmp(&b.path)));
    entries
}

fn selected<'a>(entries: &'a [Entry], paths: Option<&[String]>) -> Vec<&'a Entry> {
    entries
        .iter()
        .filter(|e| paths.is_none_or(|p| p.iter().any(|x| x == &e.path)))
        .collect()
}

/// 基线与当前内容；文件不存在的一侧为 `None`。
pub(super) fn sides(entry: &Entry) -> Option<(Vec<u8>, Option<Vec<u8>>)> {
    let baseline = if entry.created {
        Vec::new()
    } else {
        std::fs::read(entry.dir.join(BASELINE_FILE)).ok()?
    };
    let current = match std::fs::read(&entry.path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return None,
    };
    Some((baseline, current))
}

pub(super) fn classify(
    entry: &Entry,
    baseline: &[u8],
    current: Option<&[u8]>,
) -> Option<EditChangeKind> {
    match (entry.created, current) {
        (true, None) => None,
        (true, Some(_)) => Some(EditChangeKind::Created),
        (false, None) => Some(EditChangeKind::Deleted),
        (false, Some(cur)) if cur == baseline => None,
        (false, Some(_)) => Some(EditChangeKind::Modified),
    }
}

/// 单条记录的待审改动；当前内容已与基线一致时为 `None`。文件没变时复用上次的统计。
pub(super) fn change_of(entry: &Entry) -> Option<EditChange> {
    super::change_cache::get_or_compute(&entry.dir, entry.created, &entry.path, || {
        compute_change(entry)
    })
}

fn compute_change(entry: &Entry) -> Option<EditChange> {
    let (baseline, current) = sides(entry)?;
    let kind = classify(entry, &baseline, current.as_deref())?;
    let current = current.unwrap_or_default();
    let (added, removed, binary) = match (as_text(&baseline), as_text(&current)) {
        (Some(old), Some(new)) => {
            let (a, r) = line_stats(old, new);
            (a, r, false)
        }
        _ => (0, 0, true),
    };
    let churn = read_churn(&entry.dir);
    Some(EditChange {
        path: entry.path.clone(),
        kind,
        added,
        removed,
        churn_added: churn.added,
        churn_removed: churn.removed,
        binary,
    })
}

pub fn list_changes(user_root: &Path, thread_id: &str) -> Vec<EditChange> {
    let entries = read_entries(user_root, thread_id);
    entries.iter().filter_map(change_of).collect()
}

pub fn change_diff(user_root: &Path, thread_id: &str, path: &str) -> Option<EditChangeDiff> {
    let entries = read_entries(user_root, thread_id);
    let entry = entries.iter().find(|e| e.path == path)?;
    let (baseline, current) = sides(entry)?;
    let current = current.unwrap_or_default();
    if baseline.len() > MAX_DIFF_BYTES || current.len() > MAX_DIFF_BYTES {
        return None;
    }
    Some(EditChangeDiff {
        original: as_text(&baseline)?.to_owned(),
        modified: as_text(&current)?.to_owned(),
    })
}

pub(super) fn forget(entry: &Entry) {
    let _ = std::fs::remove_file(entry.dir.join(BASELINE_FILE));
    let _ = std::fs::remove_file(entry.dir.join(CREATED_MARKER));
    let _ = std::fs::remove_file(entry.dir.join(CHURN_FILE));
    let _ = std::fs::remove_file(entry.dir.join(ORDER_FILE));
    // 保留 / 撤销整个文件后，它在各个应用批次里的改前快照也没有意义了。
    super::batches::forget_snapshots(&entry.dir);
    super::change_cache::forget(&entry.dir);
}

/// 保留改动：清掉基线，下次写入重新记录。`paths` 为 `None` 表示本对话全部。
pub fn keep_changes(user_root: &Path, thread_id: &str, paths: Option<&[String]>) -> u32 {
    let entries = read_entries(user_root, thread_id);
    let chosen = selected(&entries, paths);
    chosen.iter().for_each(|e| forget(e));
    chosen.len() as u32
}

/// 部分保留（编辑器里逐块保留）：把基线换成 `content`，其余改动仍按新基线比较。
/// 新建文件由此转为普通基线，之后撤销还原为已保留的部分而不是删除。
/// 返回 `false` 表示本对话没有这个文件的记录。
pub fn set_baseline(
    user_root: &Path,
    thread_id: &str,
    path: &str,
    content: &str,
) -> std::io::Result<bool> {
    let entries = read_entries(user_root, thread_id);
    let Some(entry) = entries.iter().find(|e| e.path == path) else {
        return Ok(false);
    };
    let baseline = entry.dir.join(BASELINE_FILE);
    std::fs::write(&baseline, content)?;
    // 列表按记录时间排序，改写基线不应让文件跳到末尾。
    std::fs::File::options()
        .write(true)
        .open(&baseline)?
        .set_modified(entry.recorded_at)?;
    if entry.created {
        std::fs::remove_file(entry.dir.join(CREATED_MARKER))?;
    }
    // 基线修改时间刚被改回旧值，同长度的新基线指纹不变。
    super::change_cache::forget(&entry.dir);
    Ok(true)
}

fn undo_one(entry: &Entry) -> std::io::Result<()> {
    let target = Path::new(&entry.path);
    if entry.created {
        return match std::fs::remove_file(target) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::copy(entry.dir.join(BASELINE_FILE), target).map(|_| ())
}

/// 撤销改动：还原基线、删除新建文件。`may_write` 对每个路径做与 agent 写入同口径的授权。
pub fn undo_changes(
    user_root: &Path,
    thread_id: &str,
    paths: Option<&[String]>,
    may_write: impl Fn(&str) -> bool,
) -> EditUndoResponse {
    let entries = read_entries(user_root, thread_id);
    let mut out = EditUndoResponse::default();
    for entry in selected(&entries, paths) {
        let changed = sides(entry)
            .and_then(|(base, cur)| classify(entry, &base, cur.as_deref()))
            .is_some();
        if !changed {
            forget(entry);
            continue;
        }
        if !may_write(&entry.path) || undo_one(entry).is_err() {
            out.failed.push(entry.path.clone());
            continue;
        }
        forget(entry);
        out.restored += 1;
    }
    out
}

#[cfg(test)]
#[path = "changes_tests.rs"]
mod tests;
