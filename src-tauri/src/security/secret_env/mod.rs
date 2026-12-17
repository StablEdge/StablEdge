//! 密钥环境变量：用户在卡片 / 设置页录入的密钥，按账号作用域存系统钥匙串，
//! 只在 agent 执行 oneshot 命令时注入（本地子进程，或经 [`remote`] 送到已授权的 SSH 主机）；
//! 值只能由用户在设置页逐个查看，网关不开放读值。
//!
//! - 值：凭据注册表 [`CredentialKind::EnvSecret`]，`resource_id` = 变量名，slot 固定 [`SLOT`]；
//! - 元数据（变量名 / 用途 / 时间）：`{user_root}/secret_env/index.json`；命名分组在 user.db（[`group`]），
//!   钥匙串不可枚举，索引是"有哪些"的真相源；可用性与注入同口径，以索引 + 钥匙串为准，
//!   注册表缺行时在当前作用域自动补登记（见 [`SecretEnvStore::list`]）；
//! - 写入与删除只经前端 Tauri 命令（用户确认后），网关只开放列表与注入。

#[cfg(test)]
mod availability_tests;
pub mod codes;
pub mod generated_contract;
pub mod group;
mod index;
pub mod inject;
pub mod mask;
pub mod remote;
#[cfg(test)]
mod tests;

use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, CredentialState,
};
use crate::security::error::SecurityError;
use crate::security::keyring::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use std::collections::HashSet;

pub use generated_contract::{
    SECRET_ENV_DESCRIPTION_MAX_CHARS, SECRET_ENV_GROUP_MAX, SECRET_ENV_GROUP_NAME_MAX_CHARS,
};
pub use group::SecretEnvGroup;
pub use index::SecretEnvEntry;
pub use mask::Masker;

pub const MAX_NAME_LEN: usize = 64;
pub const MAX_VALUE_BYTES: usize = 8 * 1024;
pub const MAX_DESCRIPTION_CHARS: usize = SECRET_ENV_DESCRIPTION_MAX_CHARS;
pub const MAX_ENTRIES: usize = 128;
/// 一次录入最多几个变量，等于一组的上限；三端共用协议常量（`protocol/secret-env-v1`）。
pub const SECRET_ENV_REQUEST_MAX: usize = SECRET_ENV_GROUP_MAX;
/// 一条命令最多注入几个变量。
pub const MAX_INJECT: usize = 16;
const SLOT: &str = "value";

/// 运行时关键变量：覆盖它们会让命令本身跑不起来或改变解释器行为。
const RESERVED_NAMES: &[&str] = &[
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "PSMODULEPATH",
    "PYTHONIOENCODING",
    "PYTHONUTF8",
    "PYTHONPATH",
    "PYTHONHOME",
    "NODE_OPTIONS",
    "NODE_PATH",
];

pub fn validate_name(name: &str) -> Result<(), SecurityError> {
    let mut chars = name.chars();
    let valid = name.len() <= MAX_NAME_LEN
        && chars
            .next()
            .is_some_and(|c| c.is_ascii_uppercase() || c == '_')
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    if !valid {
        return Err(SecurityError::Validation(format!(
            "SECRET_ENV_INVALID_NAME: `{name}` 须为大写字母、数字、下划线，且不以数字开头（最长 {MAX_NAME_LEN}）"
        )));
    }
    if RESERVED_NAMES.contains(&name) {
        return Err(SecurityError::Validation(format!(
            "SECRET_ENV_RESERVED_NAME: `{name}` 是运行时关键变量，不能用作密钥变量名"
        )));
    }
    Ok(())
}

fn validate_names(names: &[String], max: usize) -> Result<(), SecurityError> {
    if names.is_empty() || names.len() > max {
        return Err(SecurityError::Validation(format!(
            "SECRET_ENV_BATCH: 需要 1~{max} 个变量名"
        )));
    }
    let mut seen = HashSet::new();
    for name in names {
        validate_name(name)?;
        if !seen.insert(name.as_str()) {
            return Err(SecurityError::Validation(format!(
                "SECRET_ENV_DUPLICATE: `{name}` 重复"
            )));
        }
    }
    Ok(())
}

/// 注入用的一条密钥；`Debug` 不打印值。
#[derive(Clone)]
pub struct SecretValue {
    pub name: String,
    pub value: String,
}

impl std::fmt::Debug for SecretValue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "SecretValue({}, <redacted>)", self.name)
    }
}

pub struct SecretEnvStore<'a> {
    keyring: &'a ApiKeyStore,
    scope: &'a AccountScopeSnapshot,
    registry: CredentialRegistry,
}

impl<'a> SecretEnvStore<'a> {
    pub fn new(
        keyring: &'a ApiKeyStore,
        scope: &'a AccountScopeSnapshot,
    ) -> Result<Self, SecurityError> {
        // 旧 index.json 分组串的懒转换先于本作用域的任何读写（见 [`group::migrate`]）。
        group::migrate::ensure(scope)?;
        Ok(Self {
            keyring,
            scope,
            registry: CredentialRegistry::for_scope(scope)?,
        })
    }

    fn locator(&self, name: &str) -> Result<CredentialLocator, SecurityError> {
        CredentialLocator::for_scope(self.scope, CredentialKind::EnvSecret, name, SLOT)
    }

    fn active_names(&self) -> Result<HashSet<String>, SecurityError> {
        Ok(self
            .registry
            .list_current_scope()?
            .into_iter()
            .filter(|row| {
                row.locator.kind == CredentialKind::EnvSecret
                    && row.state == CredentialState::Active
            })
            .map(|row| row.locator.resource_id)
            .collect())
    }

    /// 全部变量（不含值），按名字排序；`available=false` 表示索引在但钥匙串里没有值。
    ///
    /// 可用性与 [`resolve`](Self::resolve) 同口径：以钥匙串为准。注册表缺行（或不是 Active）但
    /// 钥匙串里有值时，在当前作用域补登记为 Active。定位符只按当前作用域生成，不会跨作用域补。
    pub fn list(&self) -> Result<Vec<SecretEnvEntry>, SecurityError> {
        let active = self.active_names()?;
        let groups = self.groups()?;
        let mut entries = index::read(&self.scope.user_root)?;
        for entry in &mut entries {
            entry.available = self.reconcile(&entry.name, active.contains(&entry.name));
            group::annotate(entry, &groups);
        }
        Ok(entries)
    }

    /// 钥匙串里有值即可用；顺带把缺失的注册表行补上。读钥匙串失败按不可用处理，不拖垮整个列表。
    fn reconcile(&self, name: &str, registered_active: bool) -> bool {
        let locator = match self.stored_locator(name) {
            Ok(Some(locator)) => locator,
            Ok(None) => return false,
            Err(error) => {
                tracing::warn!(name, %error, "secret env availability check failed");
                return false;
            }
        };
        if !registered_active {
            match self.registry.register_active(&locator) {
                Ok(()) => tracing::info!(name, "secret env registry row restored from keychain"),
                Err(error) => tracing::warn!(name, %error, "secret env registry repair failed"),
            }
        }
        true
    }

    /// 当前作用域钥匙串里有值时返回其定位符（只看是否存在，值随即丢弃）。
    fn stored_locator(&self, name: &str) -> Result<Option<CredentialLocator>, SecurityError> {
        let locator = self.locator(name)?;
        let present = self.keyring.load_v2_secret(&locator)?.is_some();
        Ok(present.then_some(locator))
    }

    /// 新增或覆盖，不改变分组；要放进命名组用 [`set_in_group`](Self::set_in_group)。
    /// 命令入口都走 `set_in_group`，这个便捷入口只留给测试。
    #[cfg(test)]
    pub fn set(
        &self,
        items: &[(String, String)],
        description: &str,
    ) -> Result<Vec<SecretEnvEntry>, SecurityError> {
        self.set_in_group(items, description, None, group::GROUP_SOURCE_SETTINGS)
    }

    /// 删除变量（值与元数据一起）；不存在的名字忽略。返回实际删除的个数。
    pub fn delete(&self, names: &[String]) -> Result<usize, SecurityError> {
        validate_names(names, MAX_ENTRIES)?;
        let _lock = index::lock();
        let mut entries = index::read(&self.scope.user_root)?;
        let before = entries.len();
        for name in names {
            self.registry
                .delete_secret(self.keyring, &self.locator(name)?, &[])?;
        }
        entries.retain(|entry| !names.contains(&entry.name));
        index::write(&self.scope.user_root, &entries)?;
        self.forget_members(names)?;
        tracing::info!(names = ?names, "secret env deleted");
        Ok(before - entries.len())
    }

    /// 设置页查看单个变量的当前值；只经前端命令调用，网关不开放。
    pub fn reveal(&self, name: &str) -> Result<String, SecurityError> {
        validate_name(name)?;
        let known = index::read(&self.scope.user_root)?
            .iter()
            .any(|entry| entry.name == name);
        let value = if known {
            self.keyring.load_v2_secret(&self.locator(name)?)?
        } else {
            None
        };
        let value = value.ok_or_else(|| {
            SecurityError::Validation(format!("SECRET_ENV_UNAVAILABLE: `{name}` 不可用"))
        })?;
        tracing::info!(name, "secret env revealed in settings");
        Ok(value)
    }

    /// 取出要注入的值；任一变量不可用则整体失败，报出哪些不可用。
    pub fn resolve(&self, names: &[String]) -> Result<Vec<SecretValue>, SecurityError> {
        validate_names(names, MAX_INJECT)?;
        let known: HashSet<String> = index::read(&self.scope.user_root)?
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        let mut values = Vec::with_capacity(names.len());
        let mut missing = Vec::new();
        for name in names {
            let value = if known.contains(name) {
                self.keyring.load_v2_secret(&self.locator(name)?)?
            } else {
                None
            };
            match value {
                Some(value) => values.push(SecretValue {
                    name: name.clone(),
                    value,
                }),
                None => missing.push(name.as_str()),
            }
        }
        if !missing.is_empty() {
            return Err(SecurityError::Validation(format!(
                "SECRET_ENV_UNAVAILABLE: {} 不可用；先用 secret_env list 查看，或 request 让用户录入",
                missing.join(", ")
            )));
        }
        Ok(values)
    }
}
