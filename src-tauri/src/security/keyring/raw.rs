//! 按条目名直接读写系统钥匙串的最底层操作；所有具名域（v2 凭据、会话、插件令牌……）都经这里。
//!
//! 测试构建下若 [`ApiKeyStore`] 挂了内存钥匙串（见 `memory`），读写全部走内存，不碰系统钥匙串。
use super::ApiKeyStore;
use crate::security::error::SecurityError;

impl ApiKeyStore {
    pub(crate) fn read_raw(&self, key: &str) -> Result<Option<String>, SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            return Ok(memory.get(key));
        }
        let entry = keyring::Entry::new(&self.service_name, key)
            .map_err(|error| SecurityError::Keyring(error.to_string()))?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(SecurityError::Keyring(error.to_string())),
        }
    }

    pub(crate) fn write_raw(&self, key: &str, secret: &str) -> Result<(), SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            memory.set(key, secret);
            return Ok(());
        }
        keyring::Entry::new(&self.service_name, key)
            .map_err(|error| SecurityError::Keyring(error.to_string()))?
            .set_password(secret)
            .map_err(|error| SecurityError::Keyring(error.to_string()))
    }

    pub(crate) fn delete_raw(&self, key: &str) -> Result<(), SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            memory.remove(key);
            return Ok(());
        }
        let entry = keyring::Entry::new(&self.service_name, key)
            .map_err(|error| SecurityError::Keyring(error.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(SecurityError::Keyring(error.to_string())),
        }
    }
}
