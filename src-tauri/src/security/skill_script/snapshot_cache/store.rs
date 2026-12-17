//! 快照缓存状态机（仅 Windows，Q-87）：命中 / 冷快照接管 / 构建 / 淘汰。接管与构建见 `fill`。
//!
//! 全部方法都是阻塞调用（文件 IO、等锁），调用方在 `spawn_blocking` 里执行。
//! 两类锁：`inner` 保护内存表，持有时只做内存操作（绑定缓存根除外）；每个快照名
//! 一把 `gate`，构建、接管、删除同名快照都要先拿它，同名并发只建一次。
//! 拿锁顺序固定为先 `gate` 后 `inner`，且同一线程不会同时持有两把 `gate`（候选名逐个尝试，
//! 换下一个名字前先放掉上一把）。
//!
//! 同一份内容的候选名是 `<h12>`、`<h12>-1` …（见 `naming`）：名字被别的内容或别的账号占着
//! （表里的热快照哈希不同，或磁盘上的清单对不上）就看下一个，全被占着报执行失败。

use super::super::error::SkillScriptError;
use super::build::SnapshotLimits;
use super::evict::{
    cleanup_partial_builds, is_real_dir, prepare_root, remove_entry_dir, scan_cold,
};
use super::fill::Adopt;
use super::location::{SnapshotAccount, ACCOUNT_MANIFEST};
use super::lock::open_cache_root;
use super::manifest::{read_json, remove_manifest};
use super::naming::snapshot_names;
use super::table::{locked, Bound, Gates, Inner, Slot, Snapshot, State};
use std::path::Path;
use std::sync::atomic::AtomicUsize;
use std::sync::{Arc, Mutex};

/// 快路径查表结果。
enum Lookup {
    Hit(Arc<Snapshot>),
    /// 这个名字下是另一份内容（哈希前 12 位相同、完整值不同）：换下一个名字。
    Other,
    /// 表里有，但目录里多出了项：要在 gate 下丢弃后重建。
    Stale,
    Miss,
}

pub(super) struct Store {
    inner: Mutex<Inner>,
    gates: Gates,
    pub(super) limits: SnapshotLimits,
    max_bytes: u64,
    max_handles: usize,
    pub(super) builds: AtomicUsize,
    pub(super) verifies: AtomicUsize,
}

impl Store {
    pub(super) fn new(limits: SnapshotLimits, max_bytes: u64, max_handles: usize) -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            gates: Gates::default(),
            limits,
            max_bytes,
            max_handles,
            builds: AtomicUsize::new(0),
            verifies: AtomicUsize::new(0),
        }
    }

    /// （从源目录构建的次数，对已有快照全量校验哈希的次数）；只有测试读。
    #[cfg(test)]
    pub(super) fn stats(&self) -> (usize, usize) {
        (
            self.builds.load(std::sync::atomic::Ordering::SeqCst),
            self.verifies.load(std::sync::atomic::Ordering::SeqCst),
        )
    }

    pub(super) fn acquire(
        &self,
        cache_root: &Path,
        source: &Path,
        expected: &str,
    ) -> Result<Arc<Snapshot>, SkillScriptError> {
        let names = snapshot_names(expected).ok_or(SkillScriptError::HashMismatch)?;
        let account = self.bind(cache_root)?;
        if let Some(hit) = self.find_hot(cache_root, &names, expected)? {
            return Ok(hit);
        }
        for name in &names {
            let taken = self.acquire_slot(cache_root, name, source, expected, account.as_ref())?;
            if let Some(snapshot) = taken {
                return Ok(snapshot);
            }
        }
        tracing::warn!("every skill snapshot name for this dir_hash is taken");
        Err(SkillScriptError::Execution)
    }

    /// 快路径：依次查候选名，表里已锁住的快照直接复用；被另一份内容占着就看下一个。
    fn find_hot(
        &self,
        cache_root: &Path,
        names: &[String],
        expected: &str,
    ) -> Result<Option<Arc<Snapshot>>, SkillScriptError> {
        for name in names {
            match self.lookup(cache_root, name, expected)? {
                Lookup::Hit(hit) => return Ok(Some(hit)),
                Lookup::Other => {}
                Lookup::Stale | Lookup::Miss => return Ok(None),
            }
        }
        Ok(None)
    }

    /// 在 `name` 的 gate 下取快照：命中、接管冷快照或在这个名字下构建。名字被另一份内容或
    /// 别的账号占着返回 `None`。
    fn acquire_slot(
        &self,
        cache_root: &Path,
        name: &str,
        source: &Path,
        expected: &str,
        account: Option<&SnapshotAccount>,
    ) -> Result<Option<Arc<Snapshot>>, SkillScriptError> {
        let gate = self.gates.get(name);
        let guard = locked(&gate);
        match self.lookup(cache_root, name, expected)? {
            Lookup::Hit(hit) => return Ok(Some(hit)),
            Lookup::Other => return Ok(None),
            Lookup::Stale => self.discard(cache_root, name)?,
            Lookup::Miss => {}
        }
        let snapshot = match self.adopt_cold(cache_root, name, expected, account)? {
            Adopt::Adopted(snapshot) => snapshot,
            Adopt::Foreign => return Ok(None),
            Adopt::Vacant => self.build(cache_root, name, source, expected, account)?,
        };
        let snapshot = Arc::new(snapshot);
        {
            let mut inner = locked(&self.inner);
            if inner.is_bound_to(cache_root) {
                let clock = inner.tick();
                inner
                    .slots
                    .insert(name.to_owned(), Slot::hot(&snapshot, clock));
            }
        }
        drop(guard);
        self.evict_over_budget(cache_root, name);
        Ok(Some(snapshot))
    }

    /// 归还运行用的快照；目录清单变了就丢弃（下次重建）并返回 `false`。
    pub(super) fn finish(&self, cache_root: &Path, snapshot: Arc<Snapshot>) -> bool {
        if snapshot.check_intact() {
            return true;
        }
        tracing::warn!("skill snapshot changed during script run; discarding");
        let name = snapshot.name.clone();
        drop(snapshot);
        let gate = self.gates.get(&name);
        let guard = locked(&gate);
        let _ = self.discard(cache_root, &name);
        drop(guard);
        false
    }

    /// 授权用的只读查表：只认已锁住且清单完好的快照；不绑定、不接管冷快照、不构建。
    pub(super) fn peek(&self, cache_root: &Path, expected: &str) -> Option<Arc<Snapshot>> {
        let names = snapshot_names(expected)?;
        self.find_hot(cache_root, &names, expected).ok().flatten()
    }

    /// 解绑 `cache_root`：清空表、放掉缓存根句柄。句柄在表锁外关闭。
    pub(super) fn release_root(&self, cache_root: &Path) {
        let released = {
            let mut inner = locked(&self.inner);
            if !inner.is_bound_to(cache_root) {
                return;
            }
            (inner.bound.take(), std::mem::take(&mut inner.slots))
        };
        drop(released);
    }

    /// 绑定缓存根（账号切换时换根）：换根即清空表、放掉旧锁，清理半成品并登记冷快照。
    /// 返回缓存根 `.account` 记的账号。
    fn bind(&self, cache_root: &Path) -> Result<Option<SnapshotAccount>, SkillScriptError> {
        let mut inner = locked(&self.inner);
        if let Some(bound) = inner.bound.as_ref() {
            if bound.cache_root == cache_root {
                return Ok(bound.account.clone());
            }
        }
        inner.bound = None;
        inner.slots.clear();
        prepare_root(cache_root).map_err(|_| SkillScriptError::Execution)?;
        let handle = open_cache_root(cache_root).map_err(|_| SkillScriptError::Execution)?;
        if inner.cleaned.insert(cache_root.to_path_buf()) {
            let removed = cleanup_partial_builds(cache_root);
            if removed > 0 {
                tracing::info!(removed, "removed partial skill snapshot builds");
            }
        }
        for (name, bytes) in scan_cold(cache_root) {
            inner.slots.insert(name, Slot::cold(bytes));
        }
        let account: Option<SnapshotAccount> = read_json(&cache_root.join(ACCOUNT_MANIFEST));
        inner.bound = Some(Bound {
            cache_root: cache_root.to_path_buf(),
            account: account.clone(),
            _handle: handle,
        });
        Ok(account)
    }

    /// 快路径：表里已有锁住的快照就直接复用（不复制、不扫哈希），只核对目录清单。
    fn lookup(
        &self,
        cache_root: &Path,
        name: &str,
        expected: &str,
    ) -> Result<Lookup, SkillScriptError> {
        let snapshot = {
            let mut inner = locked(&self.inner);
            if !inner.is_bound_to(cache_root) {
                return Err(SkillScriptError::Execution);
            }
            let clock = inner.tick();
            let Some(slot) = inner.slots.get_mut(name) else {
                return Ok(Lookup::Miss);
            };
            match &slot.state {
                // 前 12 位相同而完整哈希不同：不复用，也不覆盖可能在用的那份，换下一个名字。
                State::Hot(snapshot) if snapshot.dir_hash != expected => {
                    return Ok(Lookup::Other);
                }
                State::Hot(snapshot) => {
                    slot.last_used = clock;
                    Arc::clone(snapshot)
                }
                State::Cold => return Ok(Lookup::Miss),
            }
        };
        if snapshot.check_intact() {
            return Ok(Lookup::Hit(snapshot));
        }
        tracing::warn!("skill snapshot gained unexpected entries; discarding");
        Ok(Lookup::Stale)
    }

    /// 从表里摘掉并删除目录与它的清单（须持有该名的 gate）。还有运行在用时删不掉，报错；
    /// 那份快照用完后表里已无它，下次接管时校验不过会再删。
    pub(super) fn discard(&self, cache_root: &Path, name: &str) -> Result<(), SkillScriptError> {
        let slot = locked(&self.inner).slots.remove(name);
        drop(slot);
        let removed = if is_real_dir(&cache_root.join(name)) {
            remove_entry_dir(cache_root, name)
        } else {
            remove_manifest(cache_root, name)
        };
        removed.map_err(|error| {
            tracing::warn!(%error, "failed to remove discarded skill snapshot");
            SkillScriptError::Execution
        })
    }

    /// 超出字节或句柄上限时按 LRU 淘汰空闲快照（跳过 `keep` 和在用的），先放锁再精确删除。
    fn evict_over_budget(&self, cache_root: &Path, keep: &str) {
        loop {
            let (name, slot) = {
                let mut inner = locked(&self.inner);
                if !inner.is_bound_to(cache_root) {
                    return;
                }
                match inner.take_victim(keep, self.max_bytes, self.max_handles) {
                    Some(victim) => victim,
                    None => return,
                }
            };
            let gate = self.gates.get(&name);
            let guard = locked(&gate);
            // 摘下之后、拿到 gate 之前，别的线程可能已接管同一目录并重新登记。
            let reinserted = locked(&self.inner).slots.contains_key(&name);
            drop(slot);
            if !reinserted {
                if let Err(error) = remove_entry_dir(cache_root, &name) {
                    tracing::warn!(%error, "failed to remove evicted skill snapshot");
                }
            }
            drop(guard);
            self.gates.release(&name, gate);
        }
    }
}
