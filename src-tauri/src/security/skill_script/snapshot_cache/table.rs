//! 快照缓存的内存表（仅 Windows，Q-87）：条目状态、LRU 时钟与淘汰选择。只做内存操作。

use super::location::SnapshotAccount;
use super::lock::LockedTree;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// 一份已加锁、已校验的快照。
#[derive(Debug)]
pub(super) struct Snapshot {
    pub(super) name: String,
    /// 完整 dir_hash；目录名只取前 12 位，复用前按完整值核对。
    pub(super) dir_hash: String,
    pub(super) tree: LockedTree,
    /// 任何一次清单核对失败就置位且不再复位：别的线程随后删掉多出的项，
    /// 正在用它的运行归还时也仍判失败。
    tainted: AtomicBool,
}

impl Snapshot {
    pub(super) fn new(name: &str, dir_hash: &str, tree: LockedTree) -> Self {
        Self {
            name: name.to_owned(),
            dir_hash: dir_hash.to_owned(),
            tree,
            tainted: AtomicBool::new(false),
        }
    }

    pub(super) fn root(&self) -> &Path {
        self.tree.root()
    }

    /// 目录清单仍与加锁时一致且从未失败过。
    pub(super) fn check_intact(&self) -> bool {
        if self.tainted.load(Ordering::SeqCst) {
            return false;
        }
        let intact = self.tree.intact();
        if !intact {
            self.tainted.store(true, Ordering::SeqCst);
        }
        intact
    }
}

pub(super) enum State {
    /// 本进程已锁住并校验过。
    Hot(Arc<Snapshot>),
    /// 磁盘上已有、尚未加锁校验（上次运行留下的）；只参与淘汰记账。
    Cold,
}

pub(super) struct Slot {
    pub(super) state: State,
    pub(super) bytes: u64,
    pub(super) handles: usize,
    pub(super) last_used: u64,
}

impl Slot {
    pub(super) fn hot(snapshot: &Arc<Snapshot>, last_used: u64) -> Self {
        Self {
            state: State::Hot(Arc::clone(snapshot)),
            bytes: snapshot.tree.bytes(),
            handles: snapshot.tree.handle_count(),
            last_used,
        }
    }

    pub(super) fn cold(bytes: u64) -> Self {
        Self {
            state: State::Cold,
            bytes,
            handles: 0,
            last_used: 0,
        }
    }

    /// 没有运行在用：冷快照，或只剩表里这一份引用。
    pub(super) fn idle(&self) -> bool {
        match &self.state {
            State::Hot(snapshot) => Arc::strong_count(snapshot) == 1,
            State::Cold => true,
        }
    }
}

pub(super) struct Bound {
    pub(super) cache_root: PathBuf,
    /// 绑定时从缓存根 `.account` 读到的账号；写入新快照的清单、接管冷快照时与清单比对。
    pub(super) account: Option<SnapshotAccount>,
    /// 缓存根句柄（不共享删除）：持有期间缓存根不能被删除或改名替换。
    pub(super) _handle: File,
}

#[derive(Default)]
pub(super) struct Inner {
    pub(super) bound: Option<Bound>,
    pub(super) slots: HashMap<String, Slot>,
    clock: u64,
    /// 本进程已清理过半成品的缓存根；同一根只在首次绑定时清理，免得误删本进程在建的目录。
    pub(super) cleaned: HashSet<PathBuf>,
}

impl Inner {
    pub(super) fn is_bound_to(&self, cache_root: &Path) -> bool {
        self.bound
            .as_ref()
            .is_some_and(|bound| bound.cache_root == cache_root)
    }

    pub(super) fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }

    /// 合计超出上限时摘下最久未用、且没在用的一项（跳过 `keep`）；未超限或无可淘汰返回 `None`。
    /// 是否在用在持表锁时判定，而取用快照也必须持表锁，所以摘下的一定没人在用。
    pub(super) fn take_victim(
        &mut self,
        keep: &str,
        max_bytes: u64,
        max_handles: usize,
    ) -> Option<(String, Slot)> {
        let bytes: u64 = self.slots.values().map(|slot| slot.bytes).sum();
        let handles: usize = self.slots.values().map(|slot| slot.handles).sum();
        if bytes <= max_bytes && handles <= max_handles {
            return None;
        }
        let name = self
            .slots
            .iter()
            .filter(|(name, slot)| name.as_str() != keep && slot.idle())
            .min_by_key(|(_, slot)| slot.last_used)
            .map(|(name, _)| name.clone())?;
        let slot = self.slots.remove(&name)?;
        Some((name, slot))
    }
}

/// 每个快照名一把 gate：构建、接管、删除同名快照前先拿它。
#[derive(Default)]
pub(super) struct Gates(Mutex<HashMap<String, Arc<Mutex<()>>>>);

impl Gates {
    pub(super) fn get(&self, name: &str) -> Arc<Mutex<()>> {
        Arc::clone(locked(&self.0).entry(name.to_owned()).or_default())
    }

    /// 没人再等这把 gate 时从表里移除，表不随历史快照名增长。
    pub(super) fn release(&self, name: &str, gate: Arc<Mutex<()>>) {
        let mut gates = locked(&self.0);
        drop(gate);
        if gates
            .get(name)
            .is_some_and(|gate| Arc::strong_count(gate) == 1)
        {
            gates.remove(name);
        }
    }
}

/// 取锁；持锁线程 panic 过也照常使用（表里只有内存状态，不会半写）。
pub(super) fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
