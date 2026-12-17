//! 录入 / 覆盖变量并可选放进命名组（[`SecretEnvStore::set`] 的实现）。
//!
//! 顺序：校验 → `index::lock` → 总数上限 → 组容量只读预检（超了钥匙串与索引都不写）
//! → 写钥匙串与索引 → IMMEDIATE 事务里复检并入组。同进程由锁保证预检与入组之间没有别的写入；
//! 跨进程极端并发时复检仍可能报满，此时值已保存、变量留在未分组。

use super::super::{MAX_DESCRIPTION_CHARS, MAX_VALUE_BYTES, SECRET_ENV_REQUEST_MAX};
use super::{index, is_token, normalize_name, store, validate_names, MAX_ENTRIES};
use super::{SecretEnvEntry, SecretEnvStore};
use crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION;
use crate::security::error::SecurityError;

impl SecretEnvStore<'_> {
    /// 新增或覆盖 1~[`SECRET_ENV_REQUEST_MAX`] 个变量；`group` 为组名（不存在就新建，
    /// 来源记 `source`），`None` 时不改变量现有的分组。返回最新列表。
    pub fn set_in_group(
        &self,
        items: &[(String, String)],
        description: &str,
        group: Option<&str>,
        source: &str,
    ) -> Result<Vec<SecretEnvEntry>, SecurityError> {
        let names: Vec<String> = items.iter().map(|(name, _)| name.clone()).collect();
        validate_names(&names, SECRET_ENV_REQUEST_MAX)?;
        for (name, value) in items {
            if value.is_empty() || value.len() > MAX_VALUE_BYTES {
                return Err(SecurityError::Validation(format!(
                    "SECRET_ENV_VALUE_SIZE: `{name}` 的值须为 1 B ~ {} KB",
                    MAX_VALUE_BYTES / 1024
                )));
            }
        }
        let description: String = description
            .trim()
            .chars()
            .take(MAX_DESCRIPTION_CHARS)
            .collect();
        let group = group.map(normalize_name).transpose()?;
        // 代码托管令牌不参与分组（正常由命令层先分流，这里兜底）。
        let grouped: Vec<String> = names
            .iter()
            .filter(|name| !is_token(name))
            .cloned()
            .collect();
        let _lock = index::lock();
        let mut entries = index::read(&self.scope.user_root)?;
        let added = names
            .iter()
            .filter(|name| !entries.iter().any(|entry| &entry.name == *name))
            .count();
        if entries.len() + added > MAX_ENTRIES {
            return Err(SecurityError::Validation(format!(
                "SECRET_ENV_TOO_MANY: 最多保存 {MAX_ENTRIES} 个密钥变量"
            )));
        }
        if let Some(group) = &group {
            store::check_capacity(&self.db()?, &self.owner(), group, &grouped)?;
        }
        for (name, value) in items {
            self.registry.store_secret(
                self.keyring,
                &self.locator(name)?,
                value,
                None,
                LEGACY_KEY_GC_MIN_VERSION,
            )?;
            index::upsert(&mut entries, name, &description);
        }
        index::write(&self.scope.user_root, &entries)?;
        if let Some(group) = group.as_deref().filter(|_| !grouped.is_empty()) {
            self.in_tx(|tx, owner| {
                store::assign(tx, owner, group, &grouped, &description, source).map(drop)
            })?;
        }
        tracing::info!(names = ?names, grouped = group.is_some(), source, "secret env stored");
        self.list()
    }
}
