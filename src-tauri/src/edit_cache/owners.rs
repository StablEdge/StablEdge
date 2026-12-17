//! 跨对话按路径查找待审改动：编辑器打开的文件不在当前对话的改动里时，找出它挂在
//! 本项目哪个对话（或该对话派出的子代理工作树作用域）名下。
//!
//! 只扫当前账号 `user_root` 下、绑定到指定项目的对话；别的项目、别的账号的对话
//! 一律不看。子代理作用域 id 不在 `thread` 表里，由调用方给出它的父对话再按父对话归属判断。
//!
//! 候选条目来自进程内索引（[`super::pending_index`]），不再每次整扫 `cache/edits`；命中的条目仍从
//! 磁盘重读，结果与整扫一致。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use specta::Type;

use super::changes::{change_of, entry_at, EditChange, Entry};
use super::constants::{CHURN_FILE, EDITS_SUBDIR};
use super::pending_index::{candidates, Candidates};
use super::source_dir_name;
use crate::state::paths::CACHE;
use crate::storage::db::{open_user_db, threads_in_workspace};

/// 某个对话名下对同一文件的待审改动。
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditChangeOwner {
    /// 改动归属的 thread（保留 / 撤销 / diff 都用它）；子代理作用域时是作用域 id。
    pub thread_id: String,
    /// 子代理作用域时为派出它的对话；普通对话为 `None`。
    pub parent_thread_id: Option<String>,
    /// 对话标题（子代理作用域取父对话标题）；空标题为 `None`。
    pub title: Option<String>,
    pub change: EditChange,
    /// 最近一次写入时间（Unix 毫秒），结果按它从新到旧排列。
    pub updated_at: i64,
}

/// 与前端 `samePath` 同一口径：分隔符、末尾分隔符与盘符大小写不同视为同一路径。
pub(super) fn normalized(path: &str) -> String {
    let mut out = path.replace('\\', "/");
    while out.ends_with('/') {
        out.pop();
    }
    let mut chars = out.chars();
    if let (Some(drive), Some(':')) = (chars.next(), chars.next()) {
        if drive.is_ascii_alphabetic() {
            out.replace_range(..1, &drive.to_ascii_lowercase().to_string());
        }
    }
    out
}

fn millis(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}

/// 在 `workspace_uuid`（`None` = 全局对话）名下所有对话的改动缓存里找 `path` 的待审改动。
///
/// `scope_parent` 把子代理作用域 id 解析为父对话 id（不是作用域时返回 `None`）。
/// 已与基线一致（不算改动）的记录不返回。
pub fn find_pending_in_project(
    user_root: &Path,
    workspace_uuid: Option<&str>,
    path: &str,
    scope_parent: impl Fn(&str) -> Option<String>,
) -> rusqlite::Result<Vec<EditChangeOwner>> {
    let conn = open_user_db(user_root)?;
    let titles: HashMap<String, String> =
        threads_in_workspace(&conn, workspace_uuid.unwrap_or(""))?
            .into_iter()
            .collect();
    drop(conn);
    let wanted = normalized(path);
    let wanted_dir = source_dir_name(Path::new(path));
    let root = user_root.join(CACHE).join(EDITS_SUBDIR);
    let hits = candidates(&root, |name, origin| {
        name == wanted_dir || origin == Some(wanted.as_str())
    });
    let mut found = Vec::new();
    for Candidates { thread_id, dirs } in hits {
        let parent = scope_parent(&thread_id);
        let Some(title) = titles.get(parent.as_deref().unwrap_or(&thread_id)) else {
            continue;
        };
        let Some(entry) = first_hit(dirs, &wanted_dir, &wanted) else {
            continue;
        };
        let Some(change) = change_of(&entry) else {
            continue;
        };
        let written = std::fs::metadata(entry.dir.join(CHURN_FILE))
            .and_then(|m| m.modified())
            .unwrap_or(entry.recorded_at);
        found.push(EditChangeOwner {
            thread_id,
            parent_thread_id: parent,
            title: (!title.is_empty()).then(|| title.clone()),
            change,
            updated_at: millis(written.max(entry.recorded_at)),
        });
    }
    found.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(found)
}

/// 一个对话的候选里，按磁盘现状仍有效、且目录名或原路径命中的条目中记录得最早的那条：
/// 与整扫时「按记录时间排序后取第一个命中」同一口径。
fn first_hit(dirs: Vec<PathBuf>, wanted_dir: &str, wanted: &str) -> Option<Entry> {
    dirs.into_iter()
        .filter_map(entry_at)
        .filter(|e| {
            e.dir.file_name().is_some_and(|n| n == wanted_dir) || normalized(&e.path) == wanted
        })
        .min_by_key(|e| e.recorded_at)
}

#[cfg(test)]
#[path = "owners_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "owners_perf_tests.rs"]
mod perf_tests;
