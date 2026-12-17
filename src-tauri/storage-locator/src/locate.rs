//! 只读定位当前账号的数据目录（安装器用；宿主有自己的读写路径，由宿主测试对拍两者一致）。
//!
//! 只读 `system.db` 的账号指针与显示名，**不**选取任何凭据列（`user.password_hash` 只出现在
//! WHERE 里，与宿主选账号的条件保持一致），也不碰 keyring。

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

use crate::layout::{tenant_user_root, SYSTEM_DB_FILE};
use crate::scope::{storage_keys, IdentityKeys};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CurrentAccount {
    pub user_root: PathBuf,
    /// 后端账号的登录名（小写）或本地账号名；查不到时为 `None`。
    pub display_name: Option<String>,
    pub backend: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocateError {
    Open(String),
    Query(String),
    /// 同一身份有多条 v2 别名，宿主同样拒绝启动。
    AmbiguousAlias,
}

impl std::fmt::Display for LocateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Open(e) => write!(f, "open system.db: {e}"),
            Self::Query(e) => write!(f, "query system.db: {e}"),
            Self::AmbiguousAlias => f.write_str("ambiguous identity v2 aliases"),
        }
    }
}

const ALIAS_PROBE_LIMIT: usize = 2;

fn q(error: rusqlite::Error) -> LocateError {
    LocateError::Query(error.to_string())
}

fn has_table(conn: &Connection, name: &str) -> Result<bool, LocateError> {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1 LIMIT 1",
        params![name],
        |_| Ok(()),
    )
    .optional()
    .map(|row| row.is_some())
    .map_err(q)
}

struct ActiveRow {
    backend_user_id: String,
    tenant_id: String,
    keys: IdentityKeys,
}

fn active_identity(conn: &Connection) -> Result<Option<ActiveRow>, LocateError> {
    if !has_table(conn, "active_identity")? {
        return Ok(None);
    }
    let row = conn
        .query_row(
            "SELECT backend_user_id, tenant_id, \
                COALESCE(scope_user_id, backend_user_id), \
                COALESCE(scope_tenant_id, tenant_id) \
             FROM active_identity WHERE singleton = 1",
            [],
            |row| {
                Ok(ActiveRow {
                    backend_user_id: row.get(0)?,
                    tenant_id: row.get(1)?,
                    keys: IdentityKeys {
                        scope_user_id: row.get(2)?,
                        scope_tenant_id: row.get(3)?,
                        ..IdentityKeys::default()
                    },
                })
            },
        )
        .optional()
        .map_err(q)?;
    let Some(mut active) = row else {
        return Ok(None);
    };
    if has_table(conn, "identity_scope_alias_v2")? {
        let mut statement = conn
            .prepare(
                "SELECT storage_tenant_key, storage_user_key FROM identity_scope_alias_v2 \
                 WHERE stable_subject_id = ?1 AND auth_tenant_id = ?2 LIMIT 2",
            )
            .map_err(q)?;
        let aliases = statement
            .query_map(params![active.backend_user_id, active.tenant_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(q)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(q)?;
        if aliases.len() >= ALIAS_PROBE_LIMIT {
            return Err(LocateError::AmbiguousAlias);
        }
        if let Some((tenant, user)) = aliases.into_iter().next() {
            active.keys.storage_tenant_key = Some(tenant);
            active.keys.storage_user_key = Some(user);
        }
    }
    Ok(Some(active))
}

fn backend_display_name(
    conn: &Connection,
    keys: &IdentityKeys,
) -> Result<Option<String>, LocateError> {
    if !has_table(conn, "identity_scope_owner")? {
        return Ok(None);
    }
    conn.query_row(
        "SELECT username_lower FROM identity_scope_owner \
         WHERE scope_user_id = ?1 AND scope_tenant_id = ?2 ORDER BY recorded_at DESC LIMIT 1",
        params![keys.scope_user_id, keys.scope_tenant_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(q)
}

/// 本地设备账号：与宿主 `AuthManager::load_account_from_db` 同一选取条件，只取 id 与名字。
fn local_account(conn: &Connection) -> Result<Option<(String, String)>, LocateError> {
    if !has_table(conn, "user")? {
        return Ok(None);
    }
    conn.query_row(
        "SELECT user_id, username FROM user \
         WHERE username IS NOT NULL AND password_hash IS NOT NULL AND password_hash != '' \
         ORDER BY created_at LIMIT 1",
        [],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )
    .optional()
    .map_err(q)
}

/// `system.db` 不存在或还没有任何账号时返回 `Ok(None)`。
pub fn locate_current_account(config_dir: &Path) -> Result<Option<CurrentAccount>, LocateError> {
    let path = config_dir.join(SYSTEM_DB_FILE);
    if !path.is_file() {
        return Ok(None);
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| LocateError::Open(e.to_string()))?;
    if let Some(active) = active_identity(&conn)? {
        let keys = storage_keys(Some(&active.keys), "");
        return Ok(Some(CurrentAccount {
            user_root: tenant_user_root(config_dir, &keys.tenant_key, &keys.user_hash),
            display_name: backend_display_name(&conn, &active.keys)?,
            backend: true,
        }));
    }
    let Some((device_user_id, username)) = local_account(&conn)? else {
        return Ok(None);
    };
    let keys = storage_keys(None, &device_user_id);
    Ok(Some(CurrentAccount {
        user_root: tenant_user_root(config_dir, &keys.tenant_key, &keys.user_hash),
        display_name: Some(username),
        backend: false,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn system_db(dir: &Path, sql: &str) {
        let conn = Connection::open(dir.join(SYSTEM_DB_FILE)).unwrap();
        conn.execute_batch(
            "CREATE TABLE user(user_id TEXT, username TEXT, password_hash TEXT, created_at TEXT);
             CREATE TABLE active_identity(singleton INTEGER, backend_user_id TEXT, tenant_id TEXT,
               scope_user_id TEXT, scope_tenant_id TEXT, claimed_at TEXT);
             CREATE TABLE identity_scope_alias_v2(stable_subject_id TEXT, auth_tenant_id TEXT,
               storage_tenant_key TEXT, storage_user_key TEXT);
             CREATE TABLE identity_scope_owner(username_lower TEXT, scope_user_id TEXT,
               scope_tenant_id TEXT, recorded_at TEXT);
             INSERT INTO user VALUES('0123456789abcdef9999','jmm','h','1');",
        )
        .unwrap();
        conn.execute_batch(sql).unwrap();
    }

    #[test]
    fn missing_system_db_is_none() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(locate_current_account(dir.path()).unwrap(), None);
    }

    #[test]
    fn local_account_root() {
        let dir = tempfile::tempdir().unwrap();
        system_db(dir.path(), "");
        let found = locate_current_account(dir.path()).unwrap().unwrap();
        assert_eq!(
            found.user_root,
            tenant_user_root(dir.path(), "default", "0123456789abcdef")
        );
        assert_eq!(found.display_name.as_deref(), Some("jmm"));
        assert!(!found.backend);
    }

    #[test]
    fn backend_account_uses_alias_and_owner_name() {
        let dir = tempfile::tempdir().unwrap();
        system_db(
            dir.path(),
            "INSERT INTO active_identity VALUES(1,'b1','t1','s1','st1','x');
             INSERT INTO identity_scope_alias_v2 VALUES('b1','t1','tk','uk');
             INSERT INTO identity_scope_owner VALUES('old@acme.cn','s1','st1','1');
             INSERT INTO identity_scope_owner VALUES('work@acme.cn','s1','st1','2');",
        );
        let found = locate_current_account(dir.path()).unwrap().unwrap();
        assert_eq!(found.user_root, tenant_user_root(dir.path(), "tk", "uk"));
        assert_eq!(found.display_name.as_deref(), Some("work@acme.cn"));
        assert!(found.backend);
    }

    #[test]
    fn ambiguous_alias_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        system_db(
            dir.path(),
            "INSERT INTO active_identity VALUES(1,'b1','t1',NULL,NULL,'x');
             INSERT INTO identity_scope_alias_v2 VALUES('b1','t1','a','b');
             INSERT INTO identity_scope_alias_v2 VALUES('b1','t1','c','d');",
        );
        assert_eq!(
            locate_current_account(dir.path()),
            Err(LocateError::AmbiguousAlias)
        );
    }
}
