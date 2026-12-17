//! 设置页增删模型 Key（总对齐稿 v0.3 §4.4「D3b 命令设计」第 3、4 条；组件化后见对齐稿 v0.1 §9.2）。
//!
//! 钥匙串只有宿主一个读写方，明文不交给任何进程：sidecar 里的 MH 组件只拿 `key_ref`，
//! 发上游时由宿主出口按 `key_ref` 现取现填。所以保存、删除都只动钥匙串，不再推送或撤销；
//! 删除时连同这把 Key 的来源信任地址一起删。

use std::path::Path;

use zeroize::Zeroizing;

use super::origins;
use super::secrets::key_ref;
use crate::commands::error::{CommandResult, SerializableError};
use crate::security::credential_registry::{
    CredentialKind, CredentialLocator, CredentialRegistry, LEGACY_KEY_GC_MIN_VERSION,
};
use crate::security::ApiKeyStore;
use crate::state::AccountScopeSnapshot;

fn locate(
    scope: &AccountScopeSnapshot,
    provider: &str,
    slot: &str,
) -> CommandResult<(String, CredentialLocator, CredentialRegistry)> {
    let reference = key_ref(provider, slot)
        .ok_or_else(|| SerializableError::validation("provider or slot is not a valid key id"))?;
    let locator = CredentialLocator::for_scope(scope, CredentialKind::ModelApiKey, provider, slot)
        .map_err(|error| SerializableError::internal("ME_CORE_KEY_LOCATOR_INVALID", error))?;
    let registry = CredentialRegistry::for_scope(scope)
        .map_err(|error| SerializableError::internal("ME_CORE_KEY_REGISTRY_UNAVAILABLE", error))?;
    Ok((reference, locator, registry))
}

/// 保存或更换一把 Key。之后按组件报的生效地址登记信任（D10），登记失败只记日志。
/// 返回值沿用「是否已用上」：出口现取，写进钥匙串即生效，恒为 `true`。
pub(super) async fn set(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    origins_store: &Path,
    provider: &str,
    slot: &str,
    secret: Zeroizing<String>,
) -> CommandResult<bool> {
    if secret.trim().is_empty() {
        return Err(SerializableError::validation("key must not be empty"));
    }
    let (reference, locator, registry) = locate(scope, provider, slot)?;
    registry
        .store_secret(keyring, &locator, &secret, None, LEGACY_KEY_GC_MIN_VERSION)
        .map_err(|error| SerializableError::internal("ME_CORE_KEY_STORE_FAILED", error))?;
    if let Err(code) = origins::trust_effective_origin(origins_store, provider, &reference).await {
        tracing::warn!(
            code,
            "[me-core] key saved but its origin was not registered"
        );
    }
    Ok(true)
}

/// 删除一把 Key：删钥匙串，再删它的信任地址。
pub(super) fn delete(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    origins_store: &Path,
    provider: &str,
    slot: &str,
) -> CommandResult<()> {
    let (reference, locator, registry) = locate(scope, provider, slot)?;
    registry
        .delete_secret(keyring, &locator, &[])
        .map_err(|error| SerializableError::internal("ME_CORE_KEY_DELETE_FAILED", error))?;
    origins::forget_key(origins_store, &reference)
}
