//! 跨对话按路径查找待审改动用的进程内目录索引：`cache/edits/{thread}/{entry}` 的
//! 条目目录名与原路径旁注（规范化后）。
//!
//! 以前每次查找都整扫 `cache/edits`（每个条目 exists / metadata / 读旁注），长期使用后
//! 上千个对话、数万条目，一次查找就是十几万次文件操作。现在：
//! - 某个 `cache/edits` 根第一次被查时整扫一次建索引（懒构建）；
//! - 之后由写入方在落盘的同一处增量维护：记基线 / 交接搬入后 [`note_entry`]，整个对话目录
//!   清掉后 [`forget_thread`]；
//! - 索引只用来**缩小候选**：命中的条目查找时仍从磁盘重读（标记、记录时间、旁注），
//!   所以「保留 / 撤销」清掉标记后不必同步删索引，多出来的候选读盘时自然落选。
//!
//! 只在内存里，不落盘、不改任何持久化格式；全局一把锁，建索引期间写入方的维护等它建完。

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use super::constants::ORIGIN_FILE;
use super::owners::normalized;
use crate::security::path_norm::external_string;

/// 一个对话目录下：条目目录名 → 旁注原路径的规范化写法（读不出为 `None`）。
type ThreadEntries = BTreeMap<String, Option<String>>;
/// 一个 `cache/edits` 根下：对话目录名 → 它的条目。
type Catalog = BTreeMap<String, ThreadEntries>;

/// 按 `cache/edits` 根（规范化写法）分开的索引：不同账号的 `user_root` 互不相干。
static CATALOGS: LazyLock<Mutex<HashMap<String, Catalog>>> = LazyLock::new(Mutex::default);

/// 某个对话里命中的候选条目目录（按目录名排序）。
pub(super) struct Candidates {
    pub(super) thread_id: String,
    pub(super) dirs: Vec<PathBuf>,
}

fn catalogs() -> MutexGuard<'static, HashMap<String, Catalog>> {
    CATALOGS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 根目录的索引键：去掉 `\\?\` 前缀、统一分隔符；Windows 上路径不分大小写。
fn root_key(root: &Path) -> String {
    let key = normalized(&external_string(root));
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    }
}

fn name_of(path: &Path) -> Option<String> {
    path.file_name().map(|n| n.to_string_lossy().into_owned())
}

/// 条目旁注里的原路径（早期记录可能带 `\\?\` 前缀，统一成前端可用的形态）。
/// 整扫、索引与改动列表共用这一口径。
pub(super) fn read_origin(dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(dir.join(ORIGIN_FILE)).ok()?;
    Some(external_string(Path::new(raw.trim())))
}

fn indexed_origin(dir: &Path) -> Option<String> {
    read_origin(dir).map(|path| normalized(&path))
}

#[cfg(test)]
thread_local! {
    /// 测试用：本线程建索引时读目录的次数（根目录与每个对话目录各算一次）。
    static DIR_READS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// 测试用：本线程累计的读目录次数。
#[cfg(test)]
pub(super) fn dir_reads() -> usize {
    DIR_READS.with(std::cell::Cell::get)
}

fn count_dir_read() {
    #[cfg(test)]
    DIR_READS.with(|reads| reads.set(reads.get() + 1));
}

/// 整扫一个 `cache/edits` 根：与旧的全量查找同一口径（只看目录形态的对话目录）。
fn scan(root: &Path) -> Catalog {
    let mut catalog = Catalog::new();
    count_dir_read();
    let Ok(threads) = std::fs::read_dir(root) else {
        return catalog;
    };
    for thread in threads.flatten().filter(|d| d.path().is_dir()) {
        count_dir_read();
        let entries: ThreadEntries = std::fs::read_dir(thread.path())
            .map(|dirs| {
                dirs.flatten()
                    .map(|entry| {
                        let path = entry.path();
                        (
                            entry.file_name().to_string_lossy().into_owned(),
                            indexed_origin(&path),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        catalog.insert(thread.file_name().to_string_lossy().into_owned(), entries);
    }
    catalog
}

/// 条目目录 `{edits}/{thread}/{entry}` 刚记过基线或刚从别处搬入：按磁盘上的旁注更新索引。
///
/// 该根还没建索引时什么都不做：之后第一次查找整扫时自然会扫到。目录不存在（写入失败）也不记。
pub(super) fn note_entry(dir: &Path) {
    let Some(thread_dir) = dir.parent() else {
        return;
    };
    let (Some(root), Some(thread), Some(name)) =
        (thread_dir.parent(), name_of(thread_dir), name_of(dir))
    else {
        return;
    };
    let mut all = catalogs();
    let Some(catalog) = all.get_mut(&root_key(root)) else {
        return;
    };
    if !dir.is_dir() {
        return;
    }
    catalog
        .entry(thread)
        .or_default()
        .insert(name, indexed_origin(dir));
}

/// 对话目录 `{root}/{thread_id}` 已整个删掉（删除对话 / 子代理作用域收尾）。
pub(super) fn forget_thread(root: &Path, thread_id: &str) {
    if let Some(catalog) = catalogs().get_mut(&root_key(root)) {
        catalog.remove(thread_id);
    }
}

/// `root` 下目录名或旁注原路径命中 `hit` 的候选条目，按对话目录名、条目目录名排序。
/// 该根第一次被查时整扫建索引，之后只在内存里比对，不碰磁盘。
pub(super) fn candidates(root: &Path, hit: impl Fn(&str, Option<&str>) -> bool) -> Vec<Candidates> {
    let mut all = catalogs();
    let catalog = all.entry(root_key(root)).or_insert_with(|| scan(root));
    catalog
        .iter()
        .filter_map(|(thread_id, entries)| {
            let dirs: Vec<PathBuf> = entries
                .iter()
                .filter(|(name, origin)| hit(name, origin.as_deref()))
                .map(|(name, _)| root.join(thread_id).join(name))
                .collect();
            if dirs.is_empty() {
                return None;
            }
            Some(Candidates {
                thread_id: thread_id.clone(),
                dirs,
            })
        })
        .collect()
}

#[cfg(test)]
#[path = "pending_index_tests.rs"]
mod tests;
