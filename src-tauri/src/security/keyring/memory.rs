//! 测试专用内存钥匙串：让依赖 [`ApiKeyStore`] 的单测不读写系统钥匙串。
//!
//! 可以注入一个「拒绝」：设了以后读、写、删和可用性检查都报这个错，用来模拟 Linux 上
//! 钥匙串没有存处或锁着。
use super::ApiKeyStore;
use crate::security::error::SecurityError;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard};

/// 造一个钥匙串错误；用函数指针是因为 [`SecurityError`] 不能克隆。
pub(crate) type RefusalFactory = fn() -> SecurityError;

#[derive(Clone, Default)]
pub(crate) struct MemorySecrets {
    entries: Arc<Mutex<BTreeMap<String, String>>>,
    refusal: Arc<Mutex<Option<RefusalFactory>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl MemorySecrets {
    fn entries(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        lock(&self.entries)
    }

    /// 注入了拒绝就报那个错，否则放行。
    pub(super) fn ensure_usable(&self) -> Result<(), SecurityError> {
        match *lock(&self.refusal) {
            Some(refuse) => Err(refuse()),
            None => Ok(()),
        }
    }

    pub(super) fn get(&self, key: &str) -> Option<String> {
        self.entries().get(key).cloned()
    }

    pub(super) fn set(&self, key: &str, value: &str) {
        self.entries().insert(key.to_owned(), value.to_owned());
    }

    pub(super) fn remove(&self, key: &str) {
        self.entries().remove(key);
    }
}

impl ApiKeyStore {
    /// 内存钥匙串实例；服务名只作标识，不会落到系统钥匙串。
    pub(crate) fn in_memory() -> Self {
        Self {
            service_name: "stabledge-test-in-memory".to_owned(),
            pending_deletes: None,
            memory: Some(MemorySecrets::default()),
        }
    }

    /// 一开始就拒绝存取的内存钥匙串（模拟没有存处或锁着）。
    pub(crate) fn in_memory_refusing(refusal: RefusalFactory) -> Self {
        let store = Self::in_memory();
        store.set_memory_refusal(Some(refusal));
        store
    }

    /// 换掉或撤掉注入的拒绝；`None` 表示恢复正常。
    pub(crate) fn set_memory_refusal(&self, refusal: Option<RefusalFactory>) {
        if let Some(memory) = &self.memory {
            *lock(&memory.refusal) = refusal;
        }
    }

    /// 只看条目名是否存在（测试断言用，不取值）。
    pub(crate) fn has_raw_entry(&self, key: &str) -> bool {
        self.memory
            .as_ref()
            .is_some_and(|memory| memory.entries().contains_key(key))
    }

    /// 测试直接写原始条目（模拟旧版本留下的键）。
    pub(crate) fn seed_raw(&self, key: &str, value: &str) {
        if let Some(memory) = &self.memory {
            memory.set(key, value);
        }
    }
}
