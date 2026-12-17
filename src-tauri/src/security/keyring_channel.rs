//! 渠道 provider 凭据的 keyring 域（`channel/` 模块消费）。
//!
//! 从 `keyring.rs` 分出来是因为那边已经贴着 500 行硬上限（`check:structure` 的
//! `loc-hard-not-listed`）。域边界也更清楚：这里只存"连外部渠道用的长期票据"，
//! 与模型 API Key、插件令牌、SSH 凭据各走各自的具名槽。
//!
//! v2 注册表上线前的凭据存在旧键 `default:<storage_user_key>:channel:<provider>:<account>` 下。
//! 读取时 v2 键缺失就回退读旧键并复制校验迁移（见 `legacy_channel_keys`）。
use super::keyring::ApiKeyStore;
use crate::channel::config::ChannelConfig;
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, CredentialState,
    LEGACY_KEY_GC_MIN_VERSION,
};
use crate::security::error::SecurityError;
use crate::state::paths::DEFAULT_TENANT_ID;
use crate::state::{AccountScopeSnapshot, LOCAL_AUTH_TENANT_ID};

/// 旧键各段之间的分隔符。
const LEGACY_KEY_SEPARATOR: char = ':';
/// 旧键里标明"渠道凭据"的段名。
const LEGACY_CHANNEL_SEGMENT: &str = "channel";

impl ApiKeyStore {
    fn legacy_channel_secret_key(user_hash: &str, provider: &str, account_id: &str) -> String {
        format!(
            "{DEFAULT_TENANT_ID}{sep}{user_hash}{sep}{LEGACY_CHANNEL_SEGMENT}{sep}{provider}{sep}{account_id}",
            sep = LEGACY_KEY_SEPARATOR
        )
    }

    /// 允许回退读取（并迁移）的旧键。
    ///
    /// - 本机账号：沿用原规则，无条件回退；
    /// - 登录身份（企业 / 个人）：以下两条**同时**满足才回退，不跨公司、不跨用户：
    ///   (a) 旧键里的用户段等于当前 `storage_user_key`；
    ///   (b) 该渠道账号登记在当前作用域（当前公司 + 当前用户）的渠道配置里。
    fn legacy_channel_keys(
        scope: &AccountScopeSnapshot,
        config: &ChannelConfig,
        provider: &str,
        account_id: &str,
    ) -> Vec<String> {
        let key = Self::legacy_channel_secret_key(&scope.storage_user_key, provider, account_id);
        if scope.auth_tenant_id == LOCAL_AUTH_TENANT_ID {
            return vec![key];
        }
        let owned_by_current_user = !scope.storage_user_key.is_empty()
            && legacy_key_owner(&key, provider, account_id)
                == Some(scope.storage_user_key.as_str());
        let registered_in_current_tenant = config
            .accounts
            .iter()
            .any(|account| account.provider.slug() == provider && account.account_id == account_id);
        if owned_by_current_user && registered_in_current_tenant {
            vec![key]
        } else {
            Vec::new()
        }
    }

    pub fn store_scoped_channel_secret(
        &self,
        scope: &AccountScopeSnapshot,
        provider: &str,
        account_id: &str,
        secret: &str,
    ) -> Result<(), SecurityError> {
        let registry = CredentialRegistry::for_scope(scope)?;
        let locator =
            CredentialLocator::for_scope(scope, CredentialKind::Channel, provider, account_id)?;
        let legacy = if scope.auth_tenant_id == LOCAL_AUTH_TENANT_ID {
            Some(Self::legacy_channel_secret_key(
                &scope.storage_user_key,
                provider,
                account_id,
            ))
        } else {
            // 登录身份的旧键只在读取迁移时登记；覆盖写入时保留这份登记，旧键仍交给 GC 回收。
            registry
                .find(&locator)?
                .filter(|row| row.state == CredentialState::DeletePending)
                .and_then(|row| row.legacy_key)
        };
        registry.store_secret(
            self,
            &locator,
            secret,
            legacy.as_deref(),
            LEGACY_KEY_GC_MIN_VERSION,
        )
    }

    /// 读取渠道凭据；`config` 必须是当前作用域的渠道配置（安全条件 (b) 的依据）。
    pub fn load_scoped_channel_secret(
        &self,
        scope: &AccountScopeSnapshot,
        config: &ChannelConfig,
        provider: &str,
        account_id: &str,
    ) -> Result<Option<String>, SecurityError> {
        let registry = CredentialRegistry::for_scope(scope)?;
        let locator =
            CredentialLocator::for_scope(scope, CredentialKind::Channel, provider, account_id)?;
        let legacy = Self::legacy_channel_keys(scope, config, provider, account_id);
        registry.load_with_legacy(self, &locator, &legacy, LEGACY_KEY_GC_MIN_VERSION)
    }

    /// 删除渠道凭据（连同可回退的旧键，避免删除后旧值又被回退读出来）。
    pub fn delete_scoped_channel_secret(
        &self,
        scope: &AccountScopeSnapshot,
        config: &ChannelConfig,
        provider: &str,
        account_id: &str,
    ) -> Result<(), SecurityError> {
        let registry = CredentialRegistry::for_scope(scope)?;
        let locator =
            CredentialLocator::for_scope(scope, CredentialKind::Channel, provider, account_id)?;
        let legacy = Self::legacy_channel_keys(scope, config, provider, account_id);
        registry.delete_secret(self, &locator, &legacy)
    }
}

/// 解析旧键的用户段；键形状不符（或用户段里混了分隔符导致无法唯一切分）时返回 `None`。
fn legacy_key_owner<'a>(key: &'a str, provider: &str, account_id: &str) -> Option<&'a str> {
    let rest = key
        .strip_prefix(DEFAULT_TENANT_ID)?
        .strip_prefix(LEGACY_KEY_SEPARATOR)?;
    let (owner, tail) = rest.split_once(LEGACY_KEY_SEPARATOR)?;
    let expected_tail = format!(
        "{LEGACY_CHANNEL_SEGMENT}{sep}{provider}{sep}{account_id}",
        sep = LEGACY_KEY_SEPARATOR
    );
    (tail == expected_tail).then_some(owner)
}

#[cfg(test)]
#[path = "keyring_channel_tests.rs"]
mod tests;
