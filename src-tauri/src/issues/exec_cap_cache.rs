//! 执行封顶推导结论的短缓存（Q-49）：同一会话短时间内反复问（工具列表 + 每次工具调用）时不必每次都读库。
//!
//! 规则（fail-closed 不变）：
//! - 只缓存查清了的结论（[`Derived`]，含 `Free` / `NoExec` / `LocalEdit`）；任何读库失败、归属链查不清
//!   （[`DeriveFault`]）都不写缓存，也不会拿旧缓存放行——下一次照样读库；
//! - key 是 `(user_root, thread)`；没带 thread 的询问不走缓存；
//! - 存活 [`EXEC_CAP_CACHE_TTL`]；相关变更发生时立即整表失效（[`invalidate`]）。失效写入点：
//!   `issues::events::changed` / `delivery`（任务与投递变更，提交之后才发）、
//!   `issues::intake::runtime::announce`（待接入变更）、`commands::issue_colleague_dispatch_host`
//!   的 `AppHost::locked`（同事派出直接写库、不发事件）、`git_worktree::lifecycle::finish` 与
//!   `git_worktree::sandbox::release`（作用域注销，归属链可能变化）、`issues::assigner_relation::observe`
//!   （同事派任务的上级关系快照变了，默认值随之变）；
//! - 代数（generation）防竞争：读库前记下代数，写回时代数没变才写。读库期间发生的失效会让这次结论作废，
//!   不会把失效前读到的旧结论写进失效后的缓存。
//!
//! 测试构建里缓存按线程隔离且默认关闭（其他用例在两次判定之间直接改库、不发事件），要测缓存的用例
//! 先调 [`enable_for_this_thread`]。

use super::exec_cap_derive::{DeriveFault, Derived};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// 结论存活时长。取 3s：工具列表与紧随其后的工具调用通常在 1～2s 内问完，能命中；任务约束靠事件即时
/// 失效，TTL 只兜底事件覆盖不到的变化（如对话或作用域被删除），不宜长。须在 2～5s 之间。
pub const EXEC_CAP_CACHE_TTL: Duration = Duration::from_secs(3);
/// 条数上限：每个活跃会话一条，远够用；满了先清过期条目，仍满就整表清空（缓存只是加速，清了只多读一次库）。
pub const EXEC_CAP_CACHE_MAX_ENTRIES: usize = 256;

/// TTL 的允许区间（用户定：2～5s）；编译期守住，改常量越界直接编译失败。
const TTL_MIN_SECS: u64 = 2;
const TTL_MAX_SECS: u64 = 5;
const _: () = assert!(EXEC_CAP_CACHE_TTL.as_secs() >= TTL_MIN_SECS);
const _: () = assert!(EXEC_CAP_CACHE_TTL.as_secs() <= TTL_MAX_SECS);

/// 失效原因（只进日志）。
pub const INVALIDATE_ISSUE_CHANGED: &str = "issue_changed";
pub const INVALIDATE_DELIVERY_CHANGED: &str = "delivery_changed";
pub const INVALIDATE_INTAKE_CHANGED: &str = "intake_changed";
#[cfg_attr(feature = "me", allow(dead_code))]
pub const INVALIDATE_COLLEAGUE_DISPATCH: &str = "colleague_dispatch";
pub const INVALIDATE_SCOPE_RELEASED: &str = "scope_released";

type Key = (PathBuf, String);

struct Entry {
    derived: Derived,
    at: Instant,
}

#[derive(Default)]
struct Table {
    generation: u64,
    entries: HashMap<Key, Entry>,
}

/// 查缓存的结果：命中，或未命中并带上读库前的代数（缓存关闭时为 `None`，之后也不写回）。
pub enum Lookup {
    Hit(Derived),
    Miss(Option<u64>),
}

impl Table {
    fn lookup(&self, key: &Key, now: Instant) -> Lookup {
        match self.entries.get(key) {
            Some(entry) if now.saturating_duration_since(entry.at) < EXEC_CAP_CACHE_TTL => {
                Lookup::Hit(entry.derived.clone())
            }
            _ => Lookup::Miss(Some(self.generation)),
        }
    }

    fn store(&mut self, key: Key, derived: Derived, generation: u64, now: Instant) {
        if generation != self.generation {
            return;
        }
        if self.entries.len() >= EXEC_CAP_CACHE_MAX_ENTRIES {
            self.entries
                .retain(|_, entry| now.saturating_duration_since(entry.at) < EXEC_CAP_CACHE_TTL);
        }
        if self.entries.len() >= EXEC_CAP_CACHE_MAX_ENTRIES {
            self.entries.clear();
        }
        self.entries.insert(key, Entry { derived, at: now });
    }

    fn invalidate(&mut self) {
        self.entries.clear();
        self.generation = self.generation.wrapping_add(1);
    }
}

#[cfg(not(test))]
fn with_table<R>(f: impl FnOnce(&mut Table) -> R) -> Option<R> {
    use std::sync::{LazyLock, Mutex, PoisonError};
    static TABLE: LazyLock<Mutex<Table>> = LazyLock::new(Mutex::default);
    let mut table = TABLE.lock().unwrap_or_else(PoisonError::into_inner);
    Some(f(&mut table))
}

#[cfg(test)]
thread_local! {
    static TEST_TABLE: std::cell::RefCell<Option<Table>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn with_table<R>(f: impl FnOnce(&mut Table) -> R) -> Option<R> {
    TEST_TABLE.with(|cell| cell.borrow_mut().as_mut().map(f))
}

fn key_of(user_root: &Path, thread: Option<&str>) -> Option<Key> {
    let thread = thread.map(str::trim).filter(|t| !t.is_empty())?;
    Some((user_root.to_path_buf(), thread.to_owned()))
}

/// 查缓存；没带 thread 时总是未命中且不写回。
pub fn lookup(user_root: &Path, thread: Option<&str>) -> Lookup {
    let Some(key) = key_of(user_root, thread) else {
        return Lookup::Miss(None);
    };
    with_table(|table| table.lookup(&key, Instant::now())).unwrap_or(Lookup::Miss(None))
}

/// 写回查清了的结论；`generation` 取自同一次 [`lookup`]，期间失效过就不写。
pub fn store(user_root: &Path, thread: Option<&str>, derived: &Derived, generation: Option<u64>) {
    let (Some(key), Some(generation)) = (key_of(user_root, thread), generation) else {
        return;
    };
    with_table(|table| table.store(key, derived.clone(), generation, Instant::now()));
}

/// 先看缓存，未命中再 `read`（读库推导）；只把 `Ok` 写回。失败原样返回，不回退到旧缓存。
pub fn settled(
    user_root: &Path,
    thread: Option<&str>,
    read: impl FnOnce() -> Result<Derived, DeriveFault>,
) -> Result<Derived, DeriveFault> {
    let generation = match lookup(user_root, thread) {
        Lookup::Hit(derived) => return Ok(derived),
        Lookup::Miss(generation) => generation,
    };
    let found = read();
    if let Ok(derived) = &found {
        store(user_root, thread, derived, generation);
    }
    found
}

/// 相关变更发生（且已提交）后调用：清空全部结论并推进代数。
pub fn invalidate(reason: &'static str) {
    if with_table(Table::invalidate).is_some() {
        tracing::debug!(reason, "issues exec cap cache invalidated");
    }
}

/// 测试：当前线程的缓存开关，drop 时关闭（`--test-threads=1` 时用例共用主线程，不能漏到别的用例）。
#[cfg(test)]
#[must_use]
pub struct TestCache(());

#[cfg(test)]
impl Drop for TestCache {
    fn drop(&mut self) {
        TEST_TABLE.with(|cell| *cell.borrow_mut() = None);
    }
}

/// 测试：在当前线程打开缓存（空表），直到返回值 drop。
#[cfg(test)]
pub fn enable_for_this_thread() -> TestCache {
    TEST_TABLE.with(|cell| *cell.borrow_mut() = Some(Table::default()));
    TestCache(())
}

/// 测试：把当前线程缓存里的条目都往前拨 `by`，模拟时间流逝（TTL 到期）。
#[cfg(test)]
pub fn age_all(by: Duration) {
    with_table(|table| {
        for entry in table.entries.values_mut() {
            entry.at = entry.at.checked_sub(by).unwrap_or(entry.at);
        }
    });
}

/// 测试：当前线程缓存的条数（未打开时为 0）。
#[cfg(test)]
pub fn len() -> usize {
    with_table(|table| table.entries.len()).unwrap_or(0)
}
