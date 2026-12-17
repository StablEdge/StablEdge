//! 待删的钥匙串条目账本（只有 Linux 会用上）。
//!
//! 退出登录时如果钥匙串锁着或没应答，会话条目删不掉。为了不让退出卡住，先把条目名记在
//! 这本账上、照常退出；以后钥匙串能用时（下次读会话、存会话、点登录）再补删。账上有名字
//! 的会话一律当作已经删了，读不出来，所以重启后也不会自己登回去。
//!
//! 账本只记条目名（`<tenant>:<user_hash>:...` 这类定位串），不记任何凭据内容。写入是
//! 先写临时文件再改名，进程中途退出也不会留下半个文件。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use super::ApiKeyStore;
use crate::security::error::SecurityError;

/// 账本文件名，放在宿主配置目录下（存储域 `machine.keyring_pending_deletes`）。
pub(crate) const PENDING_DELETES_FILE_NAME: &str = "keyring-pending-deletes-v1.json";
/// 凭据存本地文件时的账本（存储域 `machine.keyring_file_pending_deletes`）。两边条目名相同，共用一本账
/// 会被另一边「删不存在的条目算成功」划掉，这边的条目就再没人删了。
pub(crate) const FILE_PENDING_DELETES_FILE_NAME: &str = "keyring-file-pending-deletes-v1.json";
const LEDGER_VERSION: u32 = 1;
const TEMP_SUFFIX: &str = "tmp";

#[derive(Debug, Default, Serialize, Deserialize)]
struct LedgerFile {
    version: u32,
    keys: BTreeSet<String>,
}

pub(crate) struct PendingDeletes {
    path: PathBuf,
    /// 同一进程里的读改写排队；跨进程只有宿主一个写入方。
    write_lock: Mutex<()>,
}

impl PendingDeletes {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self {
            path,
            write_lock: Mutex::new(()),
        }
    }

    fn guard(&self) -> MutexGuard<'_, ()> {
        self.write_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 读不到（没有文件）就是空账；内容坏了也按空账处理并记一条警告。
    fn read(&self) -> BTreeSet<String> {
        let Ok(raw) = std::fs::read_to_string(&self.path) else {
            return BTreeSet::new();
        };
        match serde_json::from_str::<LedgerFile>(&raw) {
            Ok(ledger) if ledger.version == LEDGER_VERSION => ledger.keys,
            Ok(_) | Err(_) => {
                tracing::warn!("keyring pending-delete ledger is unreadable; treating as empty");
                BTreeSet::new()
            }
        }
    }

    fn write(&self, keys: BTreeSet<String>) -> Result<(), SecurityError> {
        if keys.is_empty() {
            return match std::fs::remove_file(&self.path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(error.into()),
            };
        }
        let body = serde_json::to_vec(&LedgerFile {
            version: LEDGER_VERSION,
            keys,
        })
        .map_err(|error| SecurityError::Keyring(format!("serialize ledger: {error}")))?;
        write_atomically(&self.path, &body)
    }

    pub(crate) fn keys(&self) -> BTreeSet<String> {
        let _guard = self.guard();
        self.read()
    }

    pub(crate) fn record(&self, keys: &[String]) -> Result<(), SecurityError> {
        let _guard = self.guard();
        let mut current = self.read();
        current.extend(keys.iter().cloned());
        self.write(current)
    }

    pub(crate) fn forget(&self, key: &str) -> Result<(), SecurityError> {
        let _guard = self.guard();
        let mut current = self.read();
        if !current.remove(key) {
            return Ok(());
        }
        self.write(current)
    }
}

/// 账本路径：跟着凭据存放处走，系统钥匙串和凭据文件各记各的、各补删各的，互不读写。
pub(crate) fn host_ledger_path(config_dir: &Path, credentials_in_files: bool) -> PathBuf {
    config_dir.join(if credentials_in_files {
        FILE_PENDING_DELETES_FILE_NAME
    } else {
        PENDING_DELETES_FILE_NAME
    })
}

/// 本进程的凭据是不是存在本地文件里（只有 Linux 会是）。
#[cfg(target_os = "linux")]
fn credentials_in_files() -> bool {
    super::backend::uses_files()
}

#[cfg(not(target_os = "linux"))]
fn credentials_in_files() -> bool {
    false
}

fn write_atomically(path: &Path, body: &[u8]) -> Result<(), SecurityError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temp = path.with_extension(TEMP_SUFFIX);
    std::fs::write(&temp, body)?;
    std::fs::rename(&temp, path)?;
    Ok(())
}

impl ApiKeyStore {
    /// 宿主进程用的实例：系统钥匙串（或本地凭据文件）+ 配置目录下这一边的待删账本。
    pub(crate) fn for_host(service_name: &str, config_dir: &Path) -> Self {
        Self::new(service_name.to_owned())
            .with_pending_delete_ledger(host_ledger_path(config_dir, credentials_in_files()))
    }

    /// 接上待删账本；宿主启动时经 [`Self::for_host`] 调用，测试按需调用。
    pub(crate) fn with_pending_delete_ledger(mut self, path: PathBuf) -> Self {
        self.pending_deletes = Some(PendingDeletes::new(path));
        self
    }

    /// 把删不掉的条目记账；没接账本时返回 `false`，调用方照旧报错。
    pub(crate) fn defer_deletes(&self, keys: &[String]) -> Result<bool, SecurityError> {
        let Some(ledger) = &self.pending_deletes else {
            return Ok(false);
        };
        ledger.record(keys)?;
        Ok(true)
    }

    /// 这个条目是不是记了账、还没补删（当作已经删了）。
    pub(crate) fn is_delete_pending(&self, key: &str) -> bool {
        self.pending_deletes
            .as_ref()
            .is_some_and(|ledger| ledger.keys().contains(key))
    }

    /// 条目已经重新写入了，账上的名字作废。
    pub(crate) fn forget_pending_delete(&self, key: &str) {
        if let Some(ledger) = &self.pending_deletes {
            if let Err(error) = ledger.forget(key) {
                tracing::warn!(error = %error, "failed to update keyring pending-delete ledger");
            }
        }
    }

    /// 尽力补删账上的条目；删掉的从账上划掉。钥匙串还是不能用就停下，等下次。
    pub(crate) fn purge_pending_deletes(&self) {
        let Some(ledger) = &self.pending_deletes else {
            return;
        };
        for key in ledger.keys() {
            match self.delete_raw(&key) {
                Ok(()) => self.forget_pending_delete(&key),
                Err(error) => {
                    tracing::info!(error = %error, "keyring still unusable; pending deletes kept");
                    return;
                }
            }
        }
    }

    pub(crate) fn has_pending_deletes(&self) -> bool {
        self.pending_deletes
            .as_ref()
            .is_some_and(|ledger| !ledger.keys().is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locked() -> SecurityError {
        SecurityError::KeyringLocked(crate::security::error::KeyringLockedReason::Locked)
    }

    fn ledger_path(dir: &tempfile::TempDir) -> PathBuf {
        dir.path().join(PENDING_DELETES_FILE_NAME)
    }

    #[test]
    fn records_and_forgets_keys_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let ledger = PendingDeletes::new(ledger_path(&dir));
        ledger.record(&["a".into(), "b".into()]).unwrap();
        assert_eq!(ledger.keys().len(), 2);
        let reopened = PendingDeletes::new(ledger_path(&dir));
        assert!(reopened.keys().contains("a"));
        reopened.forget("a").unwrap();
        reopened.forget("b").unwrap();
        assert!(reopened.keys().is_empty());
        assert!(!ledger_path(&dir).exists(), "empty ledger removes its file");
    }

    #[test]
    fn corrupt_ledger_reads_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(ledger_path(&dir), b"{not json").unwrap();
        assert!(PendingDeletes::new(ledger_path(&dir)).keys().is_empty());
    }

    #[test]
    fn purge_deletes_entries_once_the_keyring_is_usable_again() {
        let dir = tempfile::tempdir().unwrap();
        let store = ApiKeyStore::in_memory().with_pending_delete_ledger(ledger_path(&dir));
        store.seed_raw("k1", "secret");
        store.set_memory_refusal(Some(locked));
        assert!(store.defer_deletes(&["k1".into()]).unwrap());
        store.purge_pending_deletes();
        assert!(store.is_delete_pending("k1"), "locked keyring keeps the ledger");
        assert!(store.has_raw_entry("k1"));
        store.set_memory_refusal(None);
        store.purge_pending_deletes();
        assert!(!store.has_pending_deletes());
        assert!(!store.has_raw_entry("k1"));
    }

    #[test]
    fn store_without_ledger_does_not_defer() {
        let store = ApiKeyStore::in_memory();
        assert!(!store.defer_deletes(&["k".into()]).unwrap());
        assert!(!store.is_delete_pending("k"));
    }
}

#[cfg(test)]
#[path = "ledger_split_tests.rs"]
mod ledger_split_tests;
