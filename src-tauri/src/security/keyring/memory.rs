//! 测试专用内存钥匙串：让依赖 [`ApiKeyStore`] 的单测不读写系统钥匙串。
use super::ApiKeyStore;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
pub(crate) struct MemorySecrets(Arc<Mutex<BTreeMap<String, String>>>);

impl MemorySecrets {
    fn entries(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, String>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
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
            memory: Some(MemorySecrets::default()),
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
