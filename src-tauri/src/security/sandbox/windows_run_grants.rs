//! 每次运行的临时授权（只读根、可执行根、程序、额外可写根、临时根）与遮挡 ACE 的引用计数（仅 Windows）。
//!
//! 身份固定后，同一工作区的并发运行共用一个 SID：两次运行都给运行时目录授了读，先结束的那次一撤
//! （`REVOKE_ACCESS` 按 SID 删），后一次就读不到了。所以按（SID，路径）计数：第一次授权时真写，
//! 掩码变宽时按并集补授，最后一个持有者走时才撤。遮挡里给 P / 通道目录加的 ACE 同理，按
//! （SID，路径，掩码，是否可继承）计数（见 `windows_acl_deny`）。
//!
//! 计数表只在持有该路径 ACL 锁时读改，与 DACL 读改写同在一段临界区里；表本身的互斥锁只持一瞬。
//! 进程被杀后计数表清空，残留的只是固定 SID 在运行根上的读授权，下次运行授权时并入、结束时撤掉。

use super::windows_acl::{lock_key, revoke_unlocked, with_path_acl_lock};
use super::windows_acl_deny::{log_acl_timing, AclStage};
use super::SandboxError;
use rappct::acl::{grant_to_package, AccessMask, ResourcePath};
use rappct::sid::AppContainerSid;
use std::collections::HashMap;
use std::hash::Hash;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Slot {
    holders: usize,
    applied: u32,
}

/// 按键计数的授权账本（纯数据结构，单测覆盖）。
#[derive(Debug)]
pub(super) struct Ledger<K> {
    slots: HashMap<K, Slot>,
}

impl<K: Eq + Hash + Clone> Ledger<K> {
    pub(super) fn new() -> Self {
        Self {
            slots: HashMap::new(),
        }
    }

    /// 要真写的掩码：第一次是 `mask`，已有持有者但掩码变宽时是并集，否则不用写（`None`）。
    pub(super) fn plan_acquire(&self, key: &K, mask: u32) -> Option<u32> {
        match self.slots.get(key) {
            None => Some(mask),
            Some(slot) if slot.applied | mask != slot.applied => Some(slot.applied | mask),
            Some(_) => None,
        }
    }

    /// 写成功之后记一个持有者。
    pub(super) fn commit(&mut self, key: K, mask: u32) {
        let slot = self.slots.entry(key).or_insert(Slot {
            holders: 0,
            applied: 0,
        });
        slot.holders += 1;
        slot.applied |= mask;
    }

    /// 去掉一个持有者；返回是否是最后一个（调用方这时才撤）。不认识的键返回 `false`。
    pub(super) fn release(&mut self, key: &K) -> bool {
        let Some(slot) = self.slots.get_mut(key) else {
            return false;
        };
        slot.holders = slot.holders.saturating_sub(1);
        if slot.holders > 0 {
            return false;
        }
        self.slots.remove(key);
        true
    }
}

type RootKey = (String, PathBuf);
/// 遮挡 ACE 的键：（SID，路径，掩码，是否可继承）。
pub(super) type EntryKey = (String, PathBuf, u32, bool);

static ROOTS: Mutex<Option<Ledger<RootKey>>> = Mutex::new(None);
static ENTRIES: Mutex<Option<Ledger<EntryKey>>> = Mutex::new(None);

fn ledger<K: Eq + Hash + Clone>(
    cell: &'static Mutex<Option<Ledger<K>>>,
) -> MutexGuard<'static, Option<Ledger<K>>> {
    cell.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 调用方已持 `key.1` 的 ACL 锁：第一次时调 `apply` 真写，成功才记数。
pub(super) fn acquire_entry<E>(
    key: &EntryKey,
    apply: impl FnOnce() -> Result<(), E>,
) -> Result<(), E> {
    let needed = ledger(&ENTRIES)
        .get_or_insert_with(Ledger::new)
        .plan_acquire(key, key.2)
        .is_some();
    if needed {
        apply()?;
    }
    ledger(&ENTRIES)
        .get_or_insert_with(Ledger::new)
        .commit(key.clone(), key.2);
    Ok(())
}

/// 调用方已持 `key.1` 的 ACL 锁：返回是否是最后一个持有者（这时才删 ACE）。
pub(super) fn release_entry(key: &EntryKey) -> bool {
    ledger(&ENTRIES)
        .get_or_insert_with(Ledger::new)
        .release(key)
}

/// 一次运行持有的临时授权；`release_all`（drop 兜底）按引用计数撤回。
pub(super) struct RunGrants {
    sid: AppContainerSid,
    held: Vec<(PathBuf, RootKey)>,
}

impl RunGrants {
    pub(super) fn new(sid: &AppContainerSid) -> Self {
        Self {
            sid: sid.clone(),
            held: Vec::new(),
        }
    }

    pub(super) fn directory(&mut self, path: &Path, mask: u32) -> Result<(), SandboxError> {
        self.grant(path, mask, || ResourcePath::Directory(path.to_path_buf()))
    }

    pub(super) fn file(&mut self, path: &Path, mask: u32) -> Result<(), SandboxError> {
        self.grant(path, mask, || ResourcePath::File(path.to_path_buf()))
    }

    fn grant(
        &mut self,
        path: &Path,
        mask: u32,
        resource: impl FnOnce() -> ResourcePath,
    ) -> Result<(), SandboxError> {
        let key: RootKey = (self.sid.as_string().to_owned(), lock_key(path));
        with_path_acl_lock(path, || {
            let needed = ledger(&ROOTS)
                .get_or_insert_with(Ledger::new)
                .plan_acquire(&key, mask);
            if let Some(union) = needed {
                grant_to_package(resource(), &self.sid, AccessMask(union))
                    .map_err(|_| SandboxError::Setup)?;
            }
            ledger(&ROOTS)
                .get_or_insert_with(Ledger::new)
                .commit(key.clone(), mask);
            Ok(())
        })?;
        self.held.push((path.to_path_buf(), key));
        Ok(())
    }

    /// 倒序撤回；不是最后一个持有者的只减计数。失败只记日志（不含路径）。
    pub(super) fn release_all(&mut self) {
        if self.held.is_empty() {
            return;
        }
        let started = std::time::Instant::now();
        let count = self.held.len();
        for (path, key) in std::mem::take(&mut self.held).into_iter().rev() {
            let result = with_path_acl_lock(&path, || {
                let last = ledger(&ROOTS).get_or_insert_with(Ledger::new).release(&key);
                if last {
                    revoke_unlocked(&path, self.sid.as_string())
                } else {
                    Ok(())
                }
            });
            if let Err(error) = result {
                tracing::warn!(%error, "failed to revoke sandbox run grant");
            }
        }
        log_acl_timing(AclStage::Revoke, started, count);
    }
}

impl Drop for RunGrants {
    fn drop(&mut self) {
        self.release_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const READ: u32 = 0b01;
    const WRITE: u32 = 0b10;

    #[test]
    fn ledger_writes_first_and_widened_grants_and_revokes_on_last_release() {
        let mut ledger = Ledger::new();
        let key = ("S".to_owned(), PathBuf::from("p"));
        assert_eq!(ledger.plan_acquire(&key, READ), Some(READ));
        ledger.commit(key.clone(), READ);
        assert_eq!(ledger.plan_acquire(&key, READ), None, "同掩码第二次不写");
        ledger.commit(key.clone(), READ);
        assert_eq!(
            ledger.plan_acquire(&key, WRITE),
            Some(READ | WRITE),
            "变宽按并集补授"
        );
        ledger.commit(key.clone(), WRITE);
        assert!(!ledger.release(&key));
        assert!(!ledger.release(&key));
        assert!(ledger.release(&key), "最后一个持有者走时才撤");
        assert!(!ledger.release(&key), "撤过之后不认识");
        assert_eq!(ledger.plan_acquire(&key, READ), Some(READ));
    }

    #[test]
    fn entry_ledger_applies_once_and_skips_failed_applies() {
        let key: EntryKey = ("S-entry-test".into(), PathBuf::from("entry"), READ, false);
        let mut applied = 0;
        acquire_entry::<()>(&key, || {
            applied += 1;
            Ok(())
        })
        .unwrap();
        acquire_entry::<()>(&key, || {
            applied += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!(applied, 1);
        assert!(!release_entry(&key));
        assert!(release_entry(&key));
        let failed = acquire_entry(&key, || Err("boom"));
        assert_eq!(failed, Err("boom"));
        assert!(!release_entry(&key), "写失败不记数");
    }
}
