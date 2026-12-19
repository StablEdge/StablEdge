//! 令牌存储的系统钥匙串适配：[`KeyringSecretStore`] 把 [`SecretStore`] 的读 / 写 / 删落到 OS Keyring
//! （Windows Credential Manager / macOS Keychain / Linux Secret Service）。条目一律经安全层
//! `security::keyring::with_system_entry` 打开，钥匙串不可用、锁着或调用超时都报 `STORE_FAILED`。

use super::{store_failed, SecretStore};
use crate::forge::codes;
use crate::forge::types::{ForgeError, ForgeResult};

/// OS Keyring 实现（Windows Credential Manager / macOS Keychain）。
pub struct KeyringSecretStore {
    service: String,
}

impl KeyringSecretStore {
    pub fn new(service: &str) -> Self {
        Self {
            service: service.to_string(),
        }
    }

    /// 经安全层开条目：Linux 上钥匙串没有存处或锁着时直接报错，调用有时限。
    fn with_entry<T: Send + 'static>(
        &self,
        name: &str,
        op: impl FnOnce(&keyring::Entry) -> keyring::Result<T> + Send + 'static,
    ) -> ForgeResult<keyring::Result<T>> {
        crate::security::keyring::with_system_entry(&self.service, name, op)
            .map_err(|error| ForgeError::new(codes::STORE_FAILED, error.keyring_open_message()))
    }
}

impl SecretStore for KeyringSecretStore {
    fn read(&self, entry: &str) -> ForgeResult<Option<String>> {
        match self.with_entry(entry, |entry| entry.get_password())? {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(store_failed("读取系统钥匙串")),
        }
    }

    fn write(&self, entry: &str, secret: &str) -> ForgeResult<()> {
        let secret = secret.to_owned();
        self.with_entry(entry, move |entry| entry.set_password(&secret))?
            .map_err(|_| store_failed("写入系统钥匙串"))
    }

    fn delete(&self, entry: &str) -> ForgeResult<()> {
        match self.with_entry(entry, |entry| entry.delete_credential())? {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(store_failed("删除系统钥匙串条目")),
        }
    }
}
