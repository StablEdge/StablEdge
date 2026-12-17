//! 当前后端登录身份（`system.db` 的 `active_identity` 与作用域别名表）的读写。

use crate::security::error::SecurityError;
use crate::security::identity_scope::{self, ScopeResolver};
use crate::security::principal::{PrincipalKind as Kind, DEFAULT_TENANT, PERSONAL_TENANT};
use crate::storage::db::open_system_db;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};

use super::{user_id_to_hash, ActiveIdentity, AuthManager, ScopeHints, SessionUsernameLookup};

impl AuthManager {
    pub fn load_active_identity(&self) -> Result<Option<ActiveIdentity>, SecurityError> {
        let conn = open_system_db(&self.config_dir)
            .map_err(|e| SecurityError::Validation(format!("open system.db: {e}")))?;
        let mut identity = conn
            .query_row(
                "SELECT backend_user_id, tenant_id, \
                    COALESCE(scope_user_id, backend_user_id), \
                    COALESCE(scope_tenant_id, tenant_id), claimed_at FROM active_identity \
             WHERE singleton = 1",
                [],
                |row| {
                    Ok(ActiveIdentity {
                        backend_user_id: row.get(0)?,
                        tenant_id: row.get(1)?,
                        scope_user_id: row.get(2)?,
                        scope_tenant_id: row.get(3)?,
                        claimed_at: row.get(4)?,
                        auth_issuer: None,
                        principal_kind: None,
                        principal_key: None,
                        storage_tenant_key: None,
                        storage_user_key: None,
                        hash_version: None,
                    })
                },
            )
            .optional()
            .map_err(|e| SecurityError::Validation(format!("read active identity: {e}")))?;
        if let Some(value) = identity.as_mut() {
            let aliases = {
                let mut statement = conn
                    .prepare(
                        "SELECT auth_issuer, principal_kind, principal_key, storage_tenant_key, \
                            storage_user_key, hash_version \
                     FROM identity_scope_alias_v2 \
                     WHERE stable_subject_id = ?1 AND auth_tenant_id = ?2 LIMIT 2",
                    )
                    .map_err(|e| {
                        SecurityError::Validation(format!("prepare identity v2 alias: {e}"))
                    })?;
                let aliases = statement
                    .query_map(params![value.backend_user_id, value.tenant_id], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, u8>(5)?,
                        ))
                    })
                    .map_err(|e| SecurityError::Validation(format!("read identity v2 alias: {e}")))?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(|e| {
                        SecurityError::Validation(format!("decode identity v2 alias: {e}"))
                    })?;
                aliases
            };
            if aliases.len() > 1 {
                return Err(SecurityError::Validation(
                    "ambiguous identity v2 aliases for active account".into(),
                ));
            }
            if let Some((issuer, kind, principal, tenant, user, version)) =
                aliases.into_iter().next()
            {
                value.auth_issuer = Some(issuer);
                value.principal_kind = crate::security::principal::PrincipalKind::parse(&kind);
                value.principal_key = Some(principal);
                value.storage_tenant_key = Some(tenant);
                value.storage_user_key = Some(user);
                value.hash_version = Some(version);
            }
        }
        Ok(identity)
    }

    /// 持久化后端登录身份，并解析它应当使用的本地存储作用域。
    ///
    /// 解析规则见 [`identity_scope`]；`session_username` 用于读取旧作用域 keyring 会话
    /// 里的登录名（生产环境传 keyring 查询，测试传纯函数）。
    pub fn set_active_identity(
        &self,
        backend_user_id: &str,
        tenant_id: &str,
        hints: ScopeHints<'_>,
        session_username: SessionUsernameLookup<'_>,
    ) -> Result<ActiveIdentity, SecurityError> {
        let backend_user_id = backend_user_id.trim();
        let tenant_id = tenant_id.trim();
        if backend_user_id.is_empty() || tenant_id.is_empty() {
            return Err(SecurityError::Validation(
                "backend_user_id and tenant_id are required".into(),
            ));
        }
        if backend_user_id.len() > 256 || tenant_id.len() > 128 {
            return Err(SecurityError::Validation(
                "active identity field exceeds length limit".into(),
            ));
        }
        let legacy_backend_user_id = hints
            .legacy_backend_user_id
            .map(str::trim)
            .filter(|value| !value.is_empty() && *value != backend_user_id);
        if legacy_backend_user_id.is_some_and(|value| value.len() > 256) {
            return Err(SecurityError::Validation(
                "legacy_backend_user_id exceeds length limit".into(),
            ));
        }
        if !tenant_id
            .chars()
            .all(|value| value.is_ascii_alphanumeric() || matches!(value, '-' | '_'))
        {
            return Err(SecurityError::Validation(
                "tenant_id contains unsafe path characters".into(),
            ));
        }
        if let Some(kind) = hints.principal_kind {
            match kind {
                Kind::Enterprise if matches!(tenant_id, DEFAULT_TENANT | PERSONAL_TENANT) => {
                    return Err(SecurityError::Validation(
                        "enterprise identity requires a company tenant".into(),
                    ));
                }
                Kind::Personal if tenant_id != PERSONAL_TENANT => {
                    return Err(SecurityError::Validation(
                        "personal identity requires the personal tenant".into(),
                    ));
                }
                Kind::Local => {
                    return Err(SecurityError::Validation(
                        "local identity cannot be installed as a backend account".into(),
                    ));
                }
                _ => {}
            }
        }
        let mut conn = open_system_db(&self.config_dir)
            .map_err(|e| SecurityError::Validation(format!("open system.db: {e}")))?;
        let previous = self.load_active_identity()?;
        let resolved = ScopeResolver {
            conn: &conn,
            config_dir: &self.config_dir,
            backend_user_id,
            tenant_id,
            previous: previous.as_ref(),
            hints: ScopeHints {
                legacy_backend_user_id,
                username: hints.username,
                auth_issuer: hints.auth_issuer,
                principal_kind: hints.principal_kind,
            },
            session_username,
        }
        .resolve()?;
        tracing::info!(
            origin = resolved.origin.as_str(),
            adopted_existing_scope =
                resolved.scope_user_id != backend_user_id || resolved.scope_tenant_id != tenant_id,
            "storage scope resolved for active identity"
        );
        let v2_scope = match (hints.auth_issuer, hints.principal_kind) {
            (Some(issuer), Some(kind)) => {
                let principal =
                    crate::security::principal::stable_principal(issuer, backend_user_id, kind)
                        .map_err(|e| SecurityError::Validation(e.into()))?;
                let scope = if resolved.origin == identity_scope::ScopeOrigin::Fresh {
                    crate::security::principal::StorageScopeKey::for_new_v2(&principal, tenant_id)
                } else {
                    crate::security::principal::StorageScopeKey::frozen_v1(
                        tenant_id,
                        &principal.principal_key,
                        &resolved.scope_tenant_id,
                        &user_id_to_hash(&resolved.scope_user_id),
                    )
                }
                .map_err(|e| SecurityError::Validation(e.into()))?;
                Some((principal, scope))
            }
            (None, None) => None,
            _ => {
                return Err(SecurityError::Validation(
                    "auth_issuer and principal_kind must be provided together".into(),
                ))
            }
        };
        let identity = ActiveIdentity {
            backend_user_id: backend_user_id.to_string(),
            tenant_id: tenant_id.to_string(),
            scope_user_id: resolved.scope_user_id,
            scope_tenant_id: resolved.scope_tenant_id,
            claimed_at: Utc::now().to_rfc3339(),
            auth_issuer: v2_scope
                .as_ref()
                .map(|(principal, _)| principal.auth_issuer.clone()),
            principal_kind: v2_scope.as_ref().map(|(principal, _)| principal.kind),
            principal_key: v2_scope
                .as_ref()
                .map(|(principal, _)| principal.principal_key.clone()),
            storage_tenant_key: v2_scope
                .as_ref()
                .map(|(_, scope)| scope.storage_tenant_key.clone()),
            storage_user_key: v2_scope
                .as_ref()
                .map(|(_, scope)| scope.storage_user_key.clone()),
            hash_version: v2_scope.as_ref().map(|(_, scope)| scope.hash_version),
        };
        let transaction = conn
            .transaction()
            .map_err(|e| SecurityError::Validation(format!("begin identity transaction: {e}")))?;
        if let Some(username) = hints.username {
            identity_scope::record_scope_owner(
                &transaction,
                username,
                &identity.scope_user_id,
                &identity.scope_tenant_id,
            )?;
        }
        if let Some((principal, scope)) = &v2_scope {
            transaction
                .execute(
                    "INSERT INTO identity_scope_alias_v2 \
                     (auth_issuer, stable_subject_id, principal_kind, auth_tenant_id, \
                      principal_key, storage_tenant_key, storage_user_key, hash_version, linked_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
                     ON CONFLICT(auth_issuer, stable_subject_id, auth_tenant_id) DO UPDATE SET \
                       principal_kind=excluded.principal_kind, \
                       principal_key=excluded.principal_key, \
                       storage_tenant_key=identity_scope_alias_v2.storage_tenant_key, \
                       storage_user_key=identity_scope_alias_v2.storage_user_key, \
                       hash_version=identity_scope_alias_v2.hash_version, \
                       linked_at=excluded.linked_at",
                    params![
                        principal.auth_issuer,
                        principal.stable_subject_id,
                        principal.kind.as_str(),
                        scope.auth_tenant_id,
                        scope.principal_key,
                        scope.storage_tenant_key,
                        scope.storage_user_key,
                        scope.hash_version,
                        identity.claimed_at,
                    ],
                )
                .map_err(|e| {
                    SecurityError::Validation(format!("write identity v2 scope alias: {e}"))
                })?;
        }
        transaction
            .execute(
                "INSERT INTO identity_scope_alias \
                 (backend_user_id, tenant_id, scope_user_id, scope_tenant_id, linked_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(backend_user_id, tenant_id) DO NOTHING",
                params![
                    identity.backend_user_id,
                    identity.tenant_id,
                    identity.scope_user_id,
                    identity.scope_tenant_id,
                    identity.claimed_at
                ],
            )
            .map_err(|e| SecurityError::Validation(format!("write identity scope alias: {e}")))?;
        transaction
            .execute(
                "INSERT INTO active_identity \
             (singleton, backend_user_id, tenant_id, scope_user_id, scope_tenant_id, claimed_at) \
             VALUES (1, ?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(singleton) DO UPDATE SET \
               backend_user_id=excluded.backend_user_id, \
               tenant_id=excluded.tenant_id, \
               scope_user_id=excluded.scope_user_id, \
               scope_tenant_id=excluded.scope_tenant_id, \
               claimed_at=excluded.claimed_at",
                params![
                    identity.backend_user_id,
                    identity.tenant_id,
                    identity.scope_user_id,
                    identity.scope_tenant_id,
                    identity.claimed_at
                ],
            )
            .map_err(|e| SecurityError::Validation(format!("write active identity: {e}")))?;
        transaction
            .commit()
            .map_err(|e| SecurityError::Validation(format!("commit active identity: {e}")))?;
        Ok(identity)
    }

    /// 记录登录名对当前存储作用域的归属；删除 keyring 会话前必须调用，否则升级后
    /// 会失去凭登录名认领旧目录的最后一条线索。
    pub fn record_scope_owner(
        &self,
        username: &str,
        scope_user_id: &str,
        scope_tenant_id: &str,
    ) -> Result<(), SecurityError> {
        let conn = open_system_db(&self.config_dir)
            .map_err(|e| SecurityError::Validation(format!("open system.db: {e}")))?;
        identity_scope::record_scope_owner(&conn, username, scope_user_id, scope_tenant_id)
    }

    pub fn clear_active_identity(&self) -> Result<(), SecurityError> {
        let conn = open_system_db(&self.config_dir)
            .map_err(|e| SecurityError::Validation(format!("open system.db: {e}")))?;
        conn.execute("DELETE FROM active_identity WHERE singleton = 1", [])
            .map_err(|e| SecurityError::Validation(format!("clear active identity: {e}")))?;
        Ok(())
    }
}
