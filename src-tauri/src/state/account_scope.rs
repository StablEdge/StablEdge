//! 后端账号身份到本地用户容器的启动期解析。

use crate::security::auth::user_id_to_hash;
use crate::security::AuthManager;
use crate::state::paths::{
    claim_device_root_for_account, migrate_v0_flat_user_root, tenant_user_root, DEFAULT_TENANT_ID,
};
use stabledge_storage_locator::{storage_keys, IdentityKeys, StorageKeys};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

/// 未登录（本机账号）时的认证租户；旧版物理键只在这个租户下无条件回退。
pub(crate) const LOCAL_AUTH_TENANT_ID: &str = "local";

/// 存储键求值与安装器共用 [`storage_keys`]。本地账号时 scope 字段已是 `default` + 设备账号，
/// 与共享规则的本地分支等价，故统一按「有身份」形状传入。
fn storage_keys_for(
    identity: Option<&crate::security::auth::ActiveIdentity>,
    scope_tenant_id: &str,
    scope_user_id: &str,
) -> StorageKeys {
    storage_keys(
        Some(&IdentityKeys {
            scope_tenant_id: scope_tenant_id.to_owned(),
            scope_user_id: scope_user_id.to_owned(),
            storage_tenant_key: identity.and_then(|value| value.storage_tenant_key.clone()),
            storage_user_key: identity.and_then(|value| value.storage_user_key.clone()),
        }),
        scope_user_id,
    )
}

#[derive(
    Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type,
)]
#[serde(rename_all = "camelCase")]
pub struct AccountScopeSnapshot {
    pub auth_tenant_id: String,
    /// Deprecated compatibility alias of `auth_tenant_id`.
    pub tenant_id: String,
    pub principal_key: String,
    pub storage_tenant_key: String,
    pub storage_user_key: String,
    pub hash_version: u8,
    /// Deprecated compatibility identity. Never use this field for authorization.
    pub user_id: String,
    /// Deprecated compatibility physical key alias.
    pub user_hash: String,
    pub user_root: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountScopeToken {
    pub auth_tenant_id: String,
    pub principal_key: String,
    pub storage_tenant_key: String,
    pub storage_user_key: String,
    pub generation: u64,
}

impl AccountScopeToken {
    pub fn from_snapshot(snapshot: &AccountScopeSnapshot, generation: u64) -> Self {
        Self {
            auth_tenant_id: snapshot.auth_tenant_id.clone(),
            principal_key: snapshot.principal_key.clone(),
            storage_tenant_key: snapshot.storage_tenant_key.clone(),
            storage_user_key: snapshot.storage_user_key.clone(),
            generation,
        }
    }

    pub fn matches(&self, snapshot: &AccountScopeSnapshot, generation: u64) -> bool {
        self.generation == generation
            && self.auth_tenant_id == snapshot.auth_tenant_id
            && self.principal_key == snapshot.principal_key
            && self.storage_tenant_key == snapshot.storage_tenant_key
            && self.storage_user_key == snapshot.storage_user_key
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum AccountScopePhase {
    Idle = 0,
    WriteFrozen = 1,
    Switching = 2,
}

impl AccountScopePhase {
    pub fn from_u8(value: u8) -> Self {
        match value {
            value if value == Self::Idle as u8 => Self::Idle,
            value if value == Self::Switching as u8 => Self::Switching,
            _ => Self::WriteFrozen,
        }
    }
}

/// 进程内账号作用域的单一真值。
///
/// 所有会跨账号存活的 Host 组件只能保存本对象的 `Arc`，不能缓存
/// `user_root`/identity 的副本。切换协调器持有全局写事务完成 teardown 后再
/// `replace`；读方每次操作取快照，因此不会在切换后重新打开旧账号路径。
#[derive(Debug)]
pub struct AccountScope {
    inner: RwLock<AccountScopeSnapshot>,
}

impl AccountScope {
    pub fn new(snapshot: AccountScopeSnapshot) -> Self {
        Self {
            inner: RwLock::new(snapshot),
        }
    }

    pub fn snapshot(&self) -> AccountScopeSnapshot {
        self.inner
            .read()
            .expect("account scope lock poisoned")
            .clone()
    }

    pub fn user_root(&self) -> PathBuf {
        self.snapshot().user_root
    }

    pub fn conversations_dir(&self) -> PathBuf {
        self.user_root().join(crate::state::paths::CONVERSATIONS)
    }

    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) fn replace(&self, next: AccountScopeSnapshot) -> AccountScopeSnapshot {
        let previous = std::mem::replace(
            &mut *self.inner.write().expect("account scope lock poisoned"),
            next,
        );
        // 换账号 / 退出登录：旧账号池里的 user.db 连接留着会占住文件（Windows 上挡后续删除、搬迁）。
        crate::storage::db::user_db_pool::evict(&previous.user_root);
        previous
    }
}

pub(super) fn resolve_startup_account_scope(
    auth: &AuthManager,
    config_dir: &Path,
) -> Result<AccountScopeSnapshot, String> {
    let device_user_id = auth
        .get_user_id()
        .map_err(|e| format!("Failed to get user_id: {e}"))?;
    let device_user_hash = user_id_to_hash(&device_user_id);

    // 先迁最老扁平目录，再允许首个后端账号认领，避免存量数据留在旧路径。
    let device_root = tenant_user_root(config_dir, DEFAULT_TENANT_ID, &device_user_hash);
    migrate_v0_flat_user_root(config_dir, &device_user_hash, &device_root)?;

    let active_identity = auth
        .load_active_identity()
        .map_err(|e| format!("Failed to load active identity: {e}"))?;
    let local_principal = crate::security::principal::stable_principal(
        "stabledge:local",
        &device_user_id,
        crate::security::principal::PrincipalKind::Local,
    )
    .map_err(str::to_owned)?;
    let (auth_tenant_id, user_id, scope_tenant_id, scope_user_id) = active_identity
        .as_ref()
        .map(|identity| {
            (
                identity.tenant_id.clone(),
                identity.backend_user_id.clone(),
                identity.scope_tenant_id.clone(),
                identity.scope_user_id.clone(),
            )
        })
        .unwrap_or_else(|| {
            (
                LOCAL_AUTH_TENANT_ID.to_string(),
                device_user_id.clone(),
                DEFAULT_TENANT_ID.to_string(),
                device_user_id,
            )
        });
    let StorageKeys {
        tenant_key: storage_tenant_key,
        user_hash,
    } = storage_keys_for(active_identity.as_ref(), &scope_tenant_id, &scope_user_id);
    let hash_version = active_identity
        .as_ref()
        .and_then(|identity| identity.hash_version)
        .unwrap_or(1);
    if active_identity.is_some() && hash_version == 1 {
        claim_device_root_for_account(
            config_dir,
            &storage_tenant_key,
            &device_user_hash,
            &user_hash,
            &user_id,
        )?;
        let base = crate::storage::data_root::skill_snapshot_base();
        super::account_claim::purge_claimed_device_snapshots(config_dir, &device_user_hash, base);
    }
    let user_root = tenant_user_root(config_dir, &storage_tenant_key, &user_hash);
    Ok(AccountScopeSnapshot {
        tenant_id: active_identity
            .as_ref()
            .map(|identity| identity.tenant_id.clone())
            .unwrap_or_else(|| DEFAULT_TENANT_ID.to_owned()),
        auth_tenant_id,
        principal_key: active_identity
            .as_ref()
            .and_then(|identity| identity.principal_key.clone())
            .unwrap_or_else(|| {
                if active_identity.is_some() {
                    format!("legacy_v1:{user_hash}")
                } else {
                    local_principal.principal_key
                }
            }),
        storage_tenant_key,
        storage_user_key: user_hash.clone(),
        hash_version,
        user_id,
        user_hash,
        user_root,
    })
}

#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn resolve_account_scope(
    auth: &AuthManager,
    config_dir: &Path,
    identity: Option<&crate::security::auth::ActiveIdentity>,
) -> Result<AccountScopeSnapshot, String> {
    let device_user_id = auth
        .get_user_id()
        .map_err(|e| format!("Failed to get user_id: {e}"))?;
    let local_principal = crate::security::principal::stable_principal(
        "stabledge:local",
        &device_user_id,
        crate::security::principal::PrincipalKind::Local,
    )
    .map_err(str::to_owned)?;
    let (auth_tenant_id, user_id, scope_tenant_id, scope_user_id) = identity
        .map(|value| {
            (
                value.tenant_id.clone(),
                value.backend_user_id.clone(),
                value.scope_tenant_id.clone(),
                value.scope_user_id.clone(),
            )
        })
        .unwrap_or_else(|| {
            (
                LOCAL_AUTH_TENANT_ID.to_owned(),
                device_user_id.clone(),
                DEFAULT_TENANT_ID.to_owned(),
                device_user_id,
            )
        });
    let StorageKeys {
        tenant_key: storage_tenant_key,
        user_hash,
    } = storage_keys_for(identity, &scope_tenant_id, &scope_user_id);
    let hash_version = identity.and_then(|value| value.hash_version).unwrap_or(1);
    Ok(AccountScopeSnapshot {
        user_root: tenant_user_root(config_dir, &storage_tenant_key, &user_hash),
        tenant_id: identity
            .map(|value| value.tenant_id.clone())
            .unwrap_or_else(|| DEFAULT_TENANT_ID.to_owned()),
        auth_tenant_id,
        principal_key: identity
            .and_then(|value| value.principal_key.clone())
            .unwrap_or_else(|| {
                if identity.is_some() {
                    format!("legacy_v1:{user_hash}")
                } else {
                    local_principal.principal_key
                }
            }),
        storage_tenant_key,
        storage_user_key: user_hash.clone(),
        hash_version,
        user_id,
        user_hash,
    })
}
