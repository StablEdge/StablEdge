//! 账号存储：令牌进 OS Keyring（[`SecretStore`]），非敏感元数据进 JSON 索引文件。
//!
//! Keyring 条目名：`forge|<用户作用域>|<账号键>`。用户作用域取当前账号的
//! user_hash，避免同一台机器上不同 StablEdge 账号共用令牌。测试用
//! 内存实现 `MemorySecretStore`，不写系统钥匙串。

#[cfg(test)]
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::codes;
use super::constants as c;
use super::secret_slot::{self, SlotSecret};
use super::types::{ForgeAccountInfo, ForgeError, ForgeResult};

/// 令牌存储抽象（生产为 OS Keyring）。
pub trait SecretStore: Send + Sync {
    fn read(&self, entry: &str) -> ForgeResult<Option<String>>;
    fn write(&self, entry: &str, secret: &str) -> ForgeResult<()>;
    fn delete(&self, entry: &str) -> ForgeResult<()>;
}

fn store_failed(what: &str) -> ForgeError {
    ForgeError::new(codes::STORE_FAILED, format!("{what}失败"))
}

fn token_missing() -> ForgeError {
    ForgeError::new(codes::ACCOUNT_REQUIRED, "账号令牌缺失，请重新连接".into())
}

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

    fn entry(&self, name: &str) -> ForgeResult<keyring::Entry> {
        keyring::Entry::new(&self.service, name).map_err(|_| store_failed("打开系统钥匙串"))
    }
}

impl SecretStore for KeyringSecretStore {
    fn read(&self, entry: &str) -> ForgeResult<Option<String>> {
        match self.entry(entry)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(store_failed("读取系统钥匙串")),
        }
    }

    fn write(&self, entry: &str, secret: &str) -> ForgeResult<()> {
        self.entry(entry)?
            .set_password(secret)
            .map_err(|_| store_failed("写入系统钥匙串"))
    }

    fn delete(&self, entry: &str) -> ForgeResult<()> {
        match self.entry(entry)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(store_failed("删除系统钥匙串条目")),
        }
    }
}

/// 内存实现（仅测试：生产路径只用系统钥匙串）。
#[cfg(test)]
#[derive(Default)]
pub struct MemorySecretStore {
    inner: Mutex<HashMap<String, String>>,
}

#[cfg(test)]
impl MemorySecretStore {
    pub fn len(&self) -> usize {
        self.inner.lock().map(|m| m.len()).unwrap_or_default()
    }
}

#[cfg(test)]
impl SecretStore for MemorySecretStore {
    fn read(&self, entry: &str) -> ForgeResult<Option<String>> {
        let map = self.inner.lock().map_err(|_| store_failed("读取令牌"))?;
        Ok(map.get(entry).cloned())
    }

    fn write(&self, entry: &str, secret: &str) -> ForgeResult<()> {
        let mut map = self.inner.lock().map_err(|_| store_failed("写入令牌"))?;
        map.insert(entry.to_string(), secret.to_string());
        Ok(())
    }

    fn delete(&self, entry: &str) -> ForgeResult<()> {
        let mut map = self.inner.lock().map_err(|_| store_failed("删除令牌"))?;
        map.remove(entry);
        Ok(())
    }
}

/// 索引文件内容。
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountIndex {
    version: u32,
    accounts: Vec<ForgeAccountInfo>,
}

/// 串行化同进程内的索引读改写。
static INDEX_LOCK: Mutex<()> = Mutex::new(());

/// 账号存储上下文：索引文件 + 令牌存储 + 用户作用域。
pub struct AccountStore {
    pub index_path: PathBuf,
    pub user_scope: String,
    pub secrets: Arc<dyn SecretStore>,
    /// 测试注入的 API 基址（生产为 `None`，按平台与主机推导）。
    pub api_base_override: Option<String>,
    /// 测试注入的 OAuth 端点基址（设备码与刷新；生产为 `None`，用平台官方地址）。
    pub oauth_base_override: Option<String>,
}

impl AccountStore {
    pub fn new(user_root: &Path, user_scope: String, secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            index_path: user_root.join(c::ACCOUNTS_INDEX_FILE),
            user_scope,
            secrets,
            api_base_override: None,
            oauth_base_override: None,
        }
    }

    /// 生产存储：OS Keyring（`service` 与宿主其它凭据共用）。
    pub fn keyring(user_root: &Path, user_scope: String, service: &str) -> Self {
        Self::new(
            user_root,
            user_scope,
            Arc::new(KeyringSecretStore::new(service)),
        )
    }

    pub fn entry_name(&self, key: &str) -> String {
        [c::KEYRING_ENTRY_PREFIX, self.user_scope.as_str(), key].join(c::KEYRING_ENTRY_SEPARATOR)
    }

    pub fn list(&self) -> ForgeResult<Vec<ForgeAccountInfo>> {
        let _guard = INDEX_LOCK
            .lock()
            .map_err(|_| store_failed("读取账号索引"))?;
        Ok(self.read_index()?.accounts)
    }

    pub fn find(&self, key: &str) -> ForgeResult<ForgeAccountInfo> {
        self.list()?
            .into_iter()
            .find(|a| a.key == key)
            .ok_or_else(|| ForgeError::new(codes::ACCOUNT_REQUIRED, "账号不存在，请先连接".into()))
    }

    /// 先写令牌再写索引；索引失败时回滚令牌，避免留下孤儿条目。
    pub fn save(&self, account: ForgeAccountInfo, token: &str) -> ForgeResult<()> {
        self.save_secret(account, &SlotSecret::Plain(token.to_string()))
    }

    /// 同 [`Self::save`]，槽位内容由调用方给（设备码令牌组一次写入）。
    pub fn save_secret(&self, account: ForgeAccountInfo, secret: &SlotSecret) -> ForgeResult<()> {
        let _guard = INDEX_LOCK
            .lock()
            .map_err(|_| store_failed("写入账号索引"))?;
        let entry = self.entry_name(&account.key);
        self.secrets.write(&entry, &secret_slot::encode(secret))?;
        let mut index = self.read_index()?;
        index.accounts.retain(|a| a.key != account.key);
        index.accounts.push(account);
        if let Err(error) = self.write_index(&index) {
            let _ = self.secrets.delete(&entry);
            return Err(error);
        }
        Ok(())
    }

    /// 删除账号与令牌；不存在时幂等。返回剩余账号。
    pub fn remove(&self, key: &str) -> ForgeResult<Vec<ForgeAccountInfo>> {
        let _guard = INDEX_LOCK
            .lock()
            .map_err(|_| store_failed("写入账号索引"))?;
        self.secrets.delete(&self.entry_name(key))?;
        let mut index = self.read_index()?;
        index.accounts.retain(|a| a.key != key);
        self.write_index(&index)?;
        Ok(index.accounts)
    }

    /// 调平台 API 用的令牌（设备码令牌组取其中的 access token）。
    pub fn token(&self, key: &str) -> ForgeResult<String> {
        let token = self.secret(key)?.access_token().to_string();
        if token.is_empty() {
            return Err(token_missing());
        }
        Ok(token)
    }

    /// 槽位内容（原文令牌或设备码令牌组）。
    pub fn secret(&self, key: &str) -> ForgeResult<SlotSecret> {
        self.secrets
            .read(&self.entry_name(key))?
            .filter(|t| !t.is_empty())
            .map(|raw| secret_slot::decode(&raw))
            .ok_or_else(token_missing)
    }

    /// 刷新后整组替换槽位（一次写入；账号已被删除时不写，免得留下孤儿条目）。
    pub fn replace_secret(&self, key: &str, secret: &SlotSecret) -> ForgeResult<()> {
        let _guard = INDEX_LOCK
            .lock()
            .map_err(|_| store_failed("写入账号索引"))?;
        if !self.read_index()?.accounts.iter().any(|a| a.key == key) {
            return Err(token_missing());
        }
        self.secrets
            .write(&self.entry_name(key), &secret_slot::encode(secret))
    }

    /// 原位换掉账号的令牌与元数据（跟随 GitHub CLI 登录的账号跟着 gh 换），登记顺序不变：选账号按登记
    /// 顺序，不能像 [`Self::save`] 那样挪到最后。账号已删除时不写；索引没写成就把槽位还原。
    pub fn replace_account(&self, account: ForgeAccountInfo, token: &str) -> ForgeResult<()> {
        let _guard = INDEX_LOCK
            .lock()
            .map_err(|_| store_failed("写入账号索引"))?;
        let mut index = self.read_index()?;
        let entry = self.entry_name(&account.key);
        let Some(slot) = index.accounts.iter_mut().find(|a| a.key == account.key) else {
            return Err(token_missing());
        };
        let previous = self.secrets.read(&entry)?;
        let plain = secret_slot::encode(&SlotSecret::Plain(token.into()));
        self.secrets.write(&entry, &plain)?;
        *slot = account;
        self.write_index(&index).inspect_err(|_| {
            let _ = match &previous {
                Some(raw) => self.secrets.write(&entry, raw),
                None => self.secrets.delete(&entry),
            };
        })
    }

    /// 令牌已失效且无法刷新：删除槽位，账号保留并标记「需要重新登录」。
    pub fn mark_reauth_required(&self, key: &str) -> ForgeResult<()> {
        let _guard = INDEX_LOCK
            .lock()
            .map_err(|_| store_failed("写入账号索引"))?;
        self.secrets.delete(&self.entry_name(key))?;
        let mut index = self.read_index()?;
        for account in index.accounts.iter_mut().filter(|a| a.key == key) {
            account.reauth_required = true;
        }
        self.write_index(&index)
    }

    fn read_index(&self) -> ForgeResult<AccountIndex> {
        match std::fs::read(&self.index_path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| store_failed("解析账号索引")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(AccountIndex {
                version: c::ACCOUNTS_INDEX_VERSION,
                accounts: Vec::new(),
            }),
            Err(_) => Err(store_failed("读取账号索引")),
        }
    }

    /// 先写临时文件再重命名，避免写到一半崩溃留下损坏的索引。
    fn write_index(&self, index: &AccountIndex) -> ForgeResult<()> {
        let parent = self
            .index_path
            .parent()
            .ok_or_else(|| store_failed("定位账号索引目录"))?;
        std::fs::create_dir_all(parent).map_err(|_| store_failed("创建账号索引目录"))?;
        let data = serde_json::to_vec_pretty(&AccountIndex {
            version: c::ACCOUNTS_INDEX_VERSION,
            accounts: index.accounts.clone(),
        })
        .map_err(|_| store_failed("序列化账号索引"))?;
        let mut tmp =
            tempfile::NamedTempFile::new_in(parent).map_err(|_| store_failed("写入账号索引"))?;
        std::io::Write::write_all(&mut tmp, &data).map_err(|_| store_failed("写入账号索引"))?;
        tmp.persist(&self.index_path)
            .map_err(|_| store_failed("写入账号索引"))?;
        Ok(())
    }
}
