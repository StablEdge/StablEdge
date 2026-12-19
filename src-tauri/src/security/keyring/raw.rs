//! 按条目名直接读写系统钥匙串的最底层操作；所有具名域（v2 凭据、会话、插件令牌……）都经这里。
//!
//! 真正碰系统钥匙串的地方都走 [`with_system_entry`]：Linux 上先探可用性、调用有时限，
//! 其余平台照旧直接开条目。测试构建下若 [`ApiKeyStore`] 挂了内存钥匙串（见 `memory`），
//! 读写全部走内存，不碰系统钥匙串。
use super::guarded::with_system_entry;
use super::ApiKeyStore;
use crate::security::error::SecurityError;

fn keyring_error(error: keyring::Error) -> SecurityError {
    SecurityError::Keyring(error.to_string())
}

impl ApiKeyStore {
    pub(crate) fn read_raw(&self, key: &str) -> Result<Option<String>, SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            memory.ensure_usable()?;
            return Ok(memory.get(key));
        }
        match with_system_entry(&self.service_name, key, |entry| entry.get_password())? {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(keyring_error(error)),
        }
    }

    pub(crate) fn write_raw(&self, key: &str, secret: &str) -> Result<(), SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            memory.ensure_usable()?;
            memory.set(key, secret);
            return Ok(());
        }
        let secret = secret.to_owned();
        with_system_entry(&self.service_name, key, move |entry| entry.set_password(&secret))?
            .map_err(keyring_error)
    }

    pub(crate) fn delete_raw(&self, key: &str) -> Result<(), SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            memory.ensure_usable()?;
            memory.remove(key);
            return Ok(());
        }
        match with_system_entry(&self.service_name, key, |entry| entry.delete_credential())? {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keyring_error(error)),
        }
    }

    /// 系统钥匙串现在能不能存取（只读探测，不弹框）。Windows、macOS 恒为可用。
    pub(crate) fn ensure_system_usable(&self) -> Result<(), SecurityError> {
        #[cfg(test)]
        if let Some(memory) = &self.memory {
            return memory.ensure_usable();
        }
        super::availability::ensure_usable()
    }
}
