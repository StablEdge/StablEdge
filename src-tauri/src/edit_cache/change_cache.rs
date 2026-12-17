//! [`change_of`](super::changes::change_of) 的进程内缓存：基线、过程累计和目标文件都没变时，
//! 直接复用上次的增删行统计。
//!
//! 大对话有几千条记录，前端每次写文件后都刷新改动列表；不缓存的话每次都要把每条记录的基线
//! 和当前内容整读一遍再算 diff（11-28 CPU 阵发）。指纹只取元数据（长度 + 修改时间），不读内容。
//!
//! 指纹分不出两种情况，分别兜住：
//! - 同一时间刻度内的同长度改写：修改时间离现在不到 [`CHANGE_CACHE_RACY_WINDOW`] 的不缓存。
//! - 写入后把修改时间改回旧值（部分保留重设基线时间、`fs::copy` 沿用源文件时间、rename 搬基线）：
//!   这些路径写完调用 [`forget`]。`forget` 推进这条记录的代次，正在算的结果若跨过了代次就不写回，
//!   免得把写入前读到的旧内容配上写入后的指纹存进去。代次按记录分开：别的记录失效不影响这条写回。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::SystemTime;

use super::changes::EditChange;
use super::constants::{
    BASELINE_FILE, CHANGE_CACHE_MAX_ENTRIES, CHANGE_CACHE_RACY_WINDOW, CHURN_FILE,
};

/// 键是条目副本目录的绝对路径（已含 user_root 与 thread，换账号 / 换对话天然隔离）。
static CACHE: LazyLock<Mutex<HashMap<PathBuf, Slot>>> = LazyLock::new(Mutex::default);
/// 代次发号器，全局单调递增：整表清空后重新出现的记录也不会撞上旧代次。0 留给「没有槽位」。
static NEXT_GEN: AtomicU64 = AtomicU64::new(0);

/// 一条记录的槽位：`forget` 只清结果、换新代次，槽位留着，正在算的旧结果才写不回来。
#[derive(Debug)]
struct Slot {
    gen: u64,
    cached: Option<CachedChange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: SystemTime,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BaselineStamp {
    /// 本对话首次写入时文件不存在，基线视为空，不看任何文件。
    Created,
    File(Stamp),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Fingerprint {
    baseline: BaselineStamp,
    /// `None`：目标文件不存在。
    current: Option<Stamp>,
    /// `None`：还没有过程累计文件。
    churn: Option<Stamp>,
}

#[derive(Debug, Clone)]
struct CachedChange {
    fp: Fingerprint,
    /// `None`：当前内容与基线一致，不算改动；这个结论同样值得缓存。
    change: Option<EditChange>,
}

/// 文件不存在为 `Ok(None)`；其它取不到元数据的情况为 `Err`，调用方据此不缓存。
fn stamp(path: &Path) -> std::io::Result<Option<Stamp>> {
    match std::fs::metadata(path) {
        Ok(meta) => Ok(Some(Stamp {
            len: meta.len(),
            modified: meta.modified()?,
        })),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// 修改时间早于 `now` 至少一个刻度窗口；在未来（时钟回拨）也算没稳定。
fn settled(stamp: &Stamp, now: SystemTime) -> bool {
    now.duration_since(stamp.modified)
        .is_ok_and(|age| age >= CHANGE_CACHE_RACY_WINDOW)
}

/// 取不到可靠指纹（基线读不到、元数据出错、刚改过）时为 `None`，此时既不查也不写缓存。
fn fingerprint(dir: &Path, created: bool, target: &Path) -> Option<Fingerprint> {
    let now = SystemTime::now();
    let baseline = if created {
        BaselineStamp::Created
    } else {
        BaselineStamp::File(stamp(&dir.join(BASELINE_FILE)).ok()??)
    };
    let current = stamp(target).ok()?;
    let churn = stamp(&dir.join(CHURN_FILE)).ok()?;
    let files = [
        match &baseline {
            BaselineStamp::File(s) => Some(s),
            BaselineStamp::Created => None,
        },
        current.as_ref(),
        churn.as_ref(),
    ];
    let all_settled = files.into_iter().flatten().all(|s| settled(s, now));
    all_settled.then_some(Fingerprint {
        baseline,
        current,
        churn,
    })
}

/// 指纹与上次相同就返回上次 `compute` 的结果（路径换成 `path`），否则现算并记下。
/// 指纹在读内容之前取：内容读到一半被改写时，存下的是旧指纹，下次自然对不上。
pub(super) fn get_or_compute(
    dir: &Path,
    created: bool,
    path: &str,
    compute: impl FnOnce() -> Option<EditChange>,
) -> Option<EditChange> {
    let Some(fp) = fingerprint(dir, created, Path::new(path)) else {
        return compute();
    };
    let (gen, hit) = lookup(dir, &fp);
    if let Some(hit) = hit {
        return hit.change.map(|mut change| {
            change.path = path.to_owned();
            change
        });
    }
    let change = compute();
    store(dir, gen, fp, change.clone());
    change
}

fn gen_of(cache: &HashMap<PathBuf, Slot>, dir: &Path) -> u64 {
    cache.get(dir).map_or(0, |slot| slot.gen)
}

/// 连同代次一起取：内容在这之后才读，之后若有 [`forget`]，[`store`] 看到代次变了就不写回。
fn lookup(dir: &Path, fp: &Fingerprint) -> (u64, Option<CachedChange>) {
    let cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    let hit = cache
        .get(dir)
        .and_then(|slot| slot.cached.as_ref())
        .filter(|hit| hit.fp == *fp)
        .cloned();
    (gen_of(&cache, dir), hit)
}

fn store(dir: &Path, gen: u64, fp: Fingerprint, change: Option<EditChange>) {
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    if gen_of(&cache, dir) != gen {
        return;
    }
    // 整表清空而不做 LRU：上限远大于单个对话的条目数，到顶只会是长时间累积，重算一轮即可。
    if cache.len() >= CHANGE_CACHE_MAX_ENTRIES && !cache.contains_key(dir) {
        cache.clear();
    }
    let cached = Some(CachedChange { fp, change });
    cache.insert(dir.to_path_buf(), Slot { gen, cached });
}

/// 写完却可能让指纹不变的路径（见模块注释）以及记录被清掉时调用。
pub(super) fn forget(dir: &Path) {
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    let gen = NEXT_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    cache.insert(dir.to_path_buf(), Slot { gen, cached: None });
}

/// 整个对话的缓存目录被删掉时调用，免得条目堆积。目录已删，正在算的结果即使写回也不会再被列出。
pub(super) fn forget_under(root: &Path) {
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    cache.retain(|dir, _| !dir.starts_with(root));
}

/// 单测用：这个副本目录当前有没有缓存结果。
#[cfg(test)]
pub(super) fn is_cached(dir: &Path) -> bool {
    CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(dir)
        .is_some_and(|slot| slot.cached.is_some())
}

#[cfg(test)]
#[path = "change_cache_tests.rs"]
mod tests;
