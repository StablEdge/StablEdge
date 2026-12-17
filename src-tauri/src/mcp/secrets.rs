//! 服务器专用密钥（§11.1）：`CredentialKind::Mcp`，`resource_id` = 服务器 id，`slot` = 变量名。
//!
//! 三个命名空间：环境变量密钥（slot 大写，`[A-Z0-9_]`）、远程请求头密钥（对外键
//! `header:<小写头名>`，落库 slot `header.<小写头名>`：凭据定位器不许 `:`）与 OAuth 登录态（对外键
//! `oauth:<名>`，落库 slot `oauth.<名>`，只有 `oauth.token` / `oauth.client`）。三类 slot 的字符集不相交，
//! 不会撞名。Bearer token 就是 `header:authorization` = `Bearer <token>`。
//!
//! `oauth:` 只归宿主登录流程（[`super::service_oauth`]）管：用户命令的 [`McpSecrets::set`] /
//! [`McpSecrets::delete`]、配置里的 `${secret:mcp/<server>/oauth:…}` 引用、「密钥」页列表一律看不到。
//! 值可能超过 Windows 凭据单条上限，按分片写。
//!
//! 只写不读：前端只能写入、删除、查看是否已设置；值只在宿主启动进程时注入。
//! 配置里的引用写作 `${secret:mcp/<server>/<KEY>}`，也可以是共用的 `${secret:NAME}`
//! （SE 密钥环境变量，[`crate::security::secret_env`]）。

use super::codes::{McpError, McpResult};
use super::config::secret_like::secret_slot;
use super::constants::SECRET_VALUE_MAX_BYTES;
use super::constants_oauth::{
    OAUTH_KEY_CLIENT, OAUTH_KEY_TOKEN, OAUTH_SECRET_NAMESPACE, OAUTH_SECRET_SLOT_PREFIX,
    OAUTH_SLOT_NAME_MAX_LEN, OAUTH_VALUE_MAX_BYTES,
};
use super::constants_remote::{
    HEADER_NAME_MAX_LEN, HEADER_SECRET_NAMESPACE, HEADER_SECRET_SLOT_PREFIX,
};
use super::constants_text::SERVER_SECRET_REF_PREFIX;
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, CredentialState,
    LEGACY_KEY_GC_MIN_VERSION,
};
use crate::security::keyring::ApiKeyStore;
use crate::security::secret_env::SecretEnvStore;
use crate::state::AccountScopeSnapshot;
use std::collections::HashSet;

/// HTTP 头名是否合法（RFC 9110 token）。
pub fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= HEADER_NAME_MAX_LEN
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// 请求头密钥的对外键：`header:<小写头名>`。
pub fn header_key(header_name: &str) -> String {
    format!(
        "{HEADER_SECRET_NAMESPACE}{}",
        header_name.trim().to_ascii_lowercase()
    )
}

/// slot → 对外键（请求头 slot 换回 `header:`、OAuth slot 换回 `oauth:` 前缀）。
pub fn key_of_slot(slot: &str) -> String {
    if let Some(name) = slot.strip_prefix(HEADER_SECRET_SLOT_PREFIX) {
        return format!("{HEADER_SECRET_NAMESPACE}{name}");
    }
    match slot.strip_prefix(OAUTH_SECRET_SLOT_PREFIX) {
        Some(name) => format!("{OAUTH_SECRET_NAMESPACE}{name}"),
        None => slot.to_owned(),
    }
}

/// 对外键是否属于宿主专用的 `oauth:` 命名空间（大小写不敏感，防止用 `OAUTH:` 绕过）。
pub fn is_oauth_key(key: &str) -> bool {
    key.trim()
        .get(..OAUTH_SECRET_NAMESPACE.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(OAUTH_SECRET_NAMESPACE))
}

fn is_oauth_slot(slot: &str) -> bool {
    slot.starts_with(OAUTH_SECRET_SLOT_PREFIX)
}

fn is_oauth_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= OAUTH_SLOT_NAME_MAX_LEN
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// 对外键规范化为 slot：`header:<名>` → `header.<小写名>`；`oauth:<名>` → `oauth.<名>`；
/// 其余按变量名（大写，非字母数字换 `_`）。
pub fn normalize_key(key: &str) -> McpResult<String> {
    let key = key.trim();
    if let Some(name) = key.strip_prefix(OAUTH_SECRET_NAMESPACE) {
        if !is_oauth_name(name) {
            return Err(McpError::config("oauth slot name is invalid"));
        }
        return Ok(format!("{OAUTH_SECRET_SLOT_PREFIX}{name}"));
    }
    if let Some(name) = key.strip_prefix(HEADER_SECRET_NAMESPACE) {
        if !is_header_name(name) {
            return Err(McpError::config(
                "header secret name is not a valid HTTP header",
            ));
        }
        return Ok(format!(
            "{HEADER_SECRET_SLOT_PREFIX}{}",
            name.to_ascii_lowercase()
        ));
    }
    let slot = secret_slot(key);
    if slot.is_empty() || slot.len() > crate::security::secret_env::MAX_NAME_LEN {
        return Err(McpError::config("secret key name is empty or too long"));
    }
    Ok(slot)
}

pub struct McpSecrets<'a> {
    keyring: &'a ApiKeyStore,
    scope: &'a AccountScopeSnapshot,
    registry: CredentialRegistry,
}

impl<'a> McpSecrets<'a> {
    pub fn new(keyring: &'a ApiKeyStore, scope: &'a AccountScopeSnapshot) -> McpResult<Self> {
        Ok(Self {
            keyring,
            scope,
            registry: CredentialRegistry::for_scope(scope)?,
        })
    }

    fn locator(&self, server_id: &str, key: &str) -> McpResult<CredentialLocator> {
        Ok(CredentialLocator::for_scope(
            self.scope,
            CredentialKind::Mcp,
            server_id,
            normalize_key(key)?,
        )?)
    }

    fn slot_locator(&self, server_id: &str, slot: &str) -> McpResult<CredentialLocator> {
        Ok(CredentialLocator::for_scope(
            self.scope,
            CredentialKind::Mcp,
            server_id,
            slot,
        )?)
    }

    /// 用户入口（「密钥」页 / 导入）的写入；`oauth:` 命名空间拒绝。
    pub fn set(&self, server_id: &str, key: &str, value: &str) -> McpResult<()> {
        reject_oauth(key)?;
        if value.is_empty() || value.len() > SECRET_VALUE_MAX_BYTES {
            return Err(McpError::config(format!(
                "secret value must be 1..={SECRET_VALUE_MAX_BYTES} bytes"
            )));
        }
        let locator = self.locator(server_id, key)?;
        self.registry.store_secret(
            self.keyring,
            &locator,
            value,
            None,
            LEGACY_KEY_GC_MIN_VERSION,
        )?;
        tracing::info!(server_id, key = %locator.slot, "mcp secret stored");
        Ok(())
    }

    /// 用户入口的删除；`oauth:` 命名空间拒绝（登出走 [`Self::delete_oauth`]）。
    pub fn delete(&self, server_id: &str, key: &str) -> McpResult<()> {
        reject_oauth(key)?;
        let locator = self.locator(server_id, key)?;
        self.registry.delete_secret(self.keyring, &locator, &[])?;
        Ok(())
    }

    /// 按 slot 删：钥匙串条目（OAuth 连同分片）与注册表行一起删。
    fn delete_slot(&self, server_id: &str, slot: &str) -> McpResult<()> {
        let locator = self.slot_locator(server_id, slot)?;
        if is_oauth_slot(slot) {
            self.keyring
                .delete_sharded_secret(&locator.keyring_key()?)?;
        }
        self.registry.delete_secret(self.keyring, &locator, &[])?;
        Ok(())
    }

    /// 删除服务器时清理其全部专用密钥：注册表里该服务器的**所有**行（不论状态、含 `oauth.*`），
    /// 再加上固定的 OAuth slot（写钥匙串成功、登记注册表失败时也不留孤儿条目）。
    /// 旧实现只按 [`Self::set_keys`]（仅 Active、对外键）删，会漏掉非 Active 行与宿主专用 slot。
    pub fn delete_all(&self, server_id: &str) -> McpResult<usize> {
        let mut slots = self.stored_slots(server_id)?;
        let stored = slots.len();
        for key in [OAUTH_KEY_TOKEN, OAUTH_KEY_CLIENT] {
            slots.insert(normalize_key(key)?);
        }
        for slot in &slots {
            self.delete_slot(server_id, slot)?;
        }
        Ok(stored)
    }

    /// 注册表里该服务器的全部 slot（任意状态）。
    fn stored_slots(&self, server_id: &str) -> McpResult<HashSet<String>> {
        Ok(self
            .registry
            .list_current_scope()?
            .into_iter()
            .filter(|row| {
                row.locator.kind == CredentialKind::Mcp && row.locator.resource_id == server_id
            })
            .map(|row| row.locator.slot)
            .collect())
    }

    /// 已设置的专用密钥（对外键，请求头为 `header:<名>`）。不含宿主专用的 `oauth:*`。
    pub fn set_keys(&self, server_id: &str) -> McpResult<HashSet<String>> {
        Ok(self
            .registry
            .list_current_scope()?
            .into_iter()
            .filter(|row| {
                row.locator.kind == CredentialKind::Mcp
                    && row.locator.resource_id == server_id
                    && row.state == CredentialState::Active
                    && !is_oauth_slot(&row.locator.slot)
            })
            .map(|row| key_of_slot(&row.locator.slot))
            .collect())
    }

    /// 宿主登录流程写 OAuth 状态（令牌集 / 客户端注册）。先写新值再登记，写入失败时旧值不变。
    pub fn set_oauth(&self, server_id: &str, key: &str, value: &str) -> McpResult<()> {
        let slot = oauth_slot(key)?;
        if value.is_empty() || value.len() > OAUTH_VALUE_MAX_BYTES {
            return Err(McpError::config(format!(
                "oauth value must be 1..={OAUTH_VALUE_MAX_BYTES} bytes"
            )));
        }
        let locator = self.slot_locator(server_id, &slot)?;
        let entry = locator.keyring_key()?;
        self.keyring.write_sharded_secret(&entry, value)?;
        if self.keyring.read_sharded_secret(&entry)?.as_deref() != Some(value) {
            return Err(McpError::storage("oauth value verification failed"));
        }
        self.registry.register_active(&locator)?;
        tracing::info!(server_id, key = %slot, "mcp oauth state stored");
        Ok(())
    }

    /// 只给宿主登录 / 刷新流程读；值不离开宿主。
    pub fn load_oauth(&self, server_id: &str, key: &str) -> McpResult<Option<String>> {
        let locator = self.slot_locator(server_id, &oauth_slot(key)?)?;
        Ok(self.keyring.read_sharded_secret(&locator.keyring_key()?)?)
    }

    pub fn delete_oauth(&self, server_id: &str, key: &str) -> McpResult<()> {
        self.delete_slot(server_id, &oauth_slot(key)?)
    }

    /// 已存值是否以 `Bearer ` 开头：只给没有元数据的旧 `Authorization` 条目推断类型用，
    /// 值不离开宿主、不进日志。
    pub fn has_bearer_value(&self, server_id: &str, key: &str) -> bool {
        self.locator(server_id, key)
            .ok()
            .and_then(|locator| self.keyring.load_v2_secret(&locator).ok().flatten())
            .is_some_and(|value| super::config::credentials::has_bearer_prefix(&value))
    }

    /// 启动时解析 `${secret:…}`：`mcp/<server>/<KEY>` 走专用密钥（只认本服务器），其他走密钥环境变量。
    pub fn resolve(&self, server_id: &str, server_name: &str, reference: &str) -> Option<String> {
        if let Some(rest) = reference.strip_prefix(SERVER_SECRET_REF_PREFIX) {
            let (owner, key) = rest.split_once('/')?;
            if owner != server_name {
                tracing::warn!(server_id, "mcp secret reference points to another server");
                return None;
            }
            if is_oauth_key(key) {
                tracing::warn!(
                    server_id,
                    "mcp secret reference points to host-only oauth state"
                );
                return None;
            }
            let locator = self.locator(server_id, key).ok()?;
            return self.keyring.load_v2_secret(&locator).ok().flatten();
        }
        let store = SecretEnvStore::new(self.keyring, self.scope).ok()?;
        store
            .resolve(&[reference.to_owned()])
            .ok()?
            .into_iter()
            .next()
            .map(|secret| secret.value)
    }
}

/// 用户入口拒绝 `oauth:`（含大小写变体）。
fn reject_oauth(key: &str) -> McpResult<()> {
    if is_oauth_key(key) {
        return Err(McpError::config(
            "oauth credentials are managed by sign-in, not by secret commands",
        ));
    }
    Ok(())
}

/// 宿主入口只认 `oauth:<名>`。
fn oauth_slot(key: &str) -> McpResult<String> {
    if !key.starts_with(OAUTH_SECRET_NAMESPACE) {
        return Err(McpError::config("not an oauth slot"));
    }
    normalize_key(key)
}

#[cfg(test)]
#[path = "secrets_tests.rs"]
mod oauth_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_slots_live_in_their_own_namespace() {
        assert_eq!(
            normalize_key("header:Authorization").unwrap(),
            "header.authorization"
        );
        assert_eq!(
            normalize_key("header:X-Api-Key").unwrap(),
            "header.x-api-key"
        );
        assert_eq!(normalize_key("AUTHORIZATION").unwrap(), "AUTHORIZATION");
        assert_eq!(normalize_key("x-api-key").unwrap(), "X_API_KEY");
        // 环境变量 slot 只含 [A-Z0-9_]，永远不会以小写 `header.` 开头。
        for env_key in ["header.authorization", "HEADER:AUTH", "header_x"] {
            let slot = normalize_key(env_key).unwrap();
            assert!(!slot.starts_with(HEADER_SECRET_SLOT_PREFIX), "{env_key}");
        }
        assert!(normalize_key("header:").is_err());
        assert!(normalize_key("header:bad name").is_err());
        assert!(normalize_key("header:a:b").is_err());
    }

    #[test]
    fn slot_and_key_round_trip() {
        let key = header_key("X-Api-Key");
        assert_eq!(key, "header:x-api-key");
        assert_eq!(key_of_slot(&normalize_key(&key).unwrap()), key);
        assert_eq!(key_of_slot("API_KEY"), "API_KEY");
    }

    #[test]
    fn header_slot_is_a_valid_credential_component() {
        let slot = normalize_key("header:x-api-key").unwrap();
        assert!(!slot.contains(':'));
        assert!(slot.chars().all(|c| !c.is_control()));
    }
}
