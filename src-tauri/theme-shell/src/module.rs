//! 模块引用计数：活着的 COM 对象、类厂、`LockServer` 锁和悬停工作线程都算一个引用，
//! 计数不为 0 时 `DllCanUnloadNow` 返回 `S_FALSE`，DLL 不会在工作线程还在跑时被卸掉。

use std::sync::atomic::{AtomicUsize, Ordering};

static REFERENCES: AtomicUsize = AtomicUsize::new(0);
static SERVER_LOCKS: AtomicUsize = AtomicUsize::new(0);

/// 持有期间模块不可卸载；放进对象字段或移进工作线程。
pub struct ModuleRef(());

impl ModuleRef {
    pub fn new() -> Self {
        REFERENCES.fetch_add(1, Ordering::AcqRel);
        Self(())
    }
}

impl Default for ModuleRef {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for ModuleRef {
    fn drop(&mut self) {
        REFERENCES.fetch_sub(1, Ordering::AcqRel);
    }
}

/// `IClassFactory::LockServer`。解锁多于加锁时不让计数回绕。
pub fn lock_server(lock: bool) {
    if lock {
        SERVER_LOCKS.fetch_add(1, Ordering::AcqRel);
    } else {
        let _ = SERVER_LOCKS.fetch_update(Ordering::AcqRel, Ordering::Acquire, |count| {
            count.checked_sub(1)
        });
    }
}

pub fn can_unload() -> bool {
    REFERENCES.load(Ordering::Acquire) == 0 && SERVER_LOCKS.load(Ordering::Acquire) == 0
}
