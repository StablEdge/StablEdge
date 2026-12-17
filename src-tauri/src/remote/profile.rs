//! `ssh_profile` CRUD。
//!
//! 连接配置行落 `user.db`（天然按用户隔离）；密码 / 私钥 passphrase **只**进
//! OS keyring（键布局 `<tenant_id>:<user_hash>:<slot>:<profile_id>`，见
//! `security/keyring.rs`），不落盘（SEC7）。

use super::codes;
use super::constants::{KEYRING_SLOT_SSH_PASSPHRASE, KEYRING_SLOT_SSH_PASSWORD};
use super::error::RemoteError;
use crate::security::ApiKeyStore;
use crate::state::AccountScopeSnapshot;
use crate::storage::db::open_user_db;
use chrono::Utc;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

/// 认证方式：密码。
pub const AUTH_METHOD_PASSWORD: &str = "password";

/// 认证方式：私钥文件（passphrase 可选）。
pub const AUTH_METHOD_KEY: &str = "key";

/// `ssh_profile` 表行（宿主内部形状；wire 形状见 [`SshProfileInfo`]）。
#[derive(Debug, Clone)]
pub struct SshProfileRecord {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_method: String,
    pub private_key_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl SshProfileRecord {
    /// 该 profile 的凭据在 keyring 中的 slot 名（按认证方式区分）。
    pub fn secret_slot(&self) -> &'static str {
        if self.auth_method == AUTH_METHOD_KEY {
            KEYRING_SLOT_SSH_PASSPHRASE
        } else {
            KEYRING_SLOT_SSH_PASSWORD
        }
    }
}

/// 前端可见的 profile 形状（不含任何凭据；`has_secret` 仅指示已配置）。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct SshProfileInfo {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_method: String,
    pub private_key_path: Option<String>,
    pub has_secret: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// `ssh_profile_save` 入参。`secret` 为 write-only：Some 时覆盖 keyring 凭据，
/// None 时保留既有凭据不动；宿主永不回传。
#[derive(Debug, Clone, Deserialize, specta::Type)]
pub struct SshProfileSaveRequest {
    pub id: Option<String>,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub auth_method: String,
    pub private_key_path: Option<String>,
    pub secret: Option<String>,
}

fn db_err(op: &str, e: impl std::fmt::Display) -> RemoteError {
    RemoteError::new(codes::SSH_PROFILE_OP_FAILED, format!("{op}: {e}"))
}

fn open_db(user_root: &Path) -> Result<Connection, RemoteError> {
    open_user_db(user_root).map_err(|e| db_err("open user.db", e))
}

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<SshProfileRecord> {
    Ok(SshProfileRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        host: row.get(2)?,
        port: row.get::<_, i64>(3)? as u16,
        username: row.get(4)?,
        auth_method: row.get(5)?,
        private_key_path: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

const SELECT_COLUMNS: &str =
    "id, name, host, port, username, auth_method, private_key_path, created_at, updated_at";

/// 列出当前用户全部 SSH profile（按名称排序）。
pub fn list_profiles(user_root: &Path) -> Result<Vec<SshProfileRecord>, RemoteError> {
    let conn = open_db(user_root)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {SELECT_COLUMNS} FROM ssh_profile ORDER BY name COLLATE NOCASE"
        ))
        .map_err(|e| db_err("prepare list", e))?;
    let rows = stmt
        .query_map([], row_to_record)
        .map_err(|e| db_err("query list", e))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| db_err("read list", e))
}

/// 按 id 查询 profile；不存在返回 `SSH_PROFILE_NOT_FOUND`。
pub fn get_profile(user_root: &Path, id: &str) -> Result<SshProfileRecord, RemoteError> {
    let conn = open_db(user_root)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {SELECT_COLUMNS} FROM ssh_profile WHERE id = ?1"
        ))
        .map_err(|e| db_err("prepare get", e))?;
    stmt.query_row(params![id], row_to_record)
        .map_err(|_| RemoteError::new(codes::SSH_PROFILE_NOT_FOUND, format!("profile {id}")))
}

/// 新建 / 更新 profile；`secret` 有值时同步写入 keyring。返回落库后的记录。
pub fn save_profile(
    user_root: &Path,
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    req: SshProfileSaveRequest,
) -> Result<SshProfileRecord, RemoteError> {
    if req.auth_method != AUTH_METHOD_PASSWORD && req.auth_method != AUTH_METHOD_KEY {
        return Err(RemoteError::new(
            codes::SSH_PROFILE_OP_FAILED,
            format!("unknown auth_method: {}", req.auth_method),
        ));
    }
    let conn = open_db(user_root)?;
    let now = Utc::now().to_rfc3339();
    let record = match &req.id {
        Some(id) => {
            let existing = get_profile(user_root, id)?;
            SshProfileRecord {
                id: id.clone(),
                name: req.name,
                host: req.host,
                port: req.port,
                username: req.username,
                auth_method: req.auth_method,
                private_key_path: req.private_key_path,
                created_at: existing.created_at,
                updated_at: now,
            }
        }
        None => SshProfileRecord {
            id: Uuid::new_v4().to_string(),
            name: req.name,
            host: req.host,
            port: req.port,
            username: req.username,
            auth_method: req.auth_method,
            private_key_path: req.private_key_path,
            created_at: now.clone(),
            updated_at: now,
        },
    };
    conn.execute(
        "INSERT OR REPLACE INTO ssh_profile \
         (id, name, host, port, username, auth_method, private_key_path, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            record.id,
            record.name,
            record.host,
            record.port as i64,
            record.username,
            record.auth_method,
            record.private_key_path,
            record.created_at,
            record.updated_at,
        ],
    )
    .map_err(|e| db_err("upsert", e))?;

    if let Some(secret) = req.secret {
        keyring
            .store_scoped_ssh_secret(scope, record.secret_slot(), &record.id, &secret)
            .map_err(|e| db_err("store secret", e))?;
    }
    Ok(record)
}

/// 删除 profile 及其 keyring 凭据（两个 slot 都清理，幂等）。
pub fn delete_profile(
    user_root: &Path,
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    id: &str,
) -> Result<(), RemoteError> {
    let conn = open_db(user_root)?;
    conn.execute("DELETE FROM ssh_profile WHERE id = ?1", params![id])
        .map_err(|e| db_err("delete", e))?;
    for slot in [KEYRING_SLOT_SSH_PASSWORD, KEYRING_SLOT_SSH_PASSPHRASE] {
        keyring
            .delete_scoped_ssh_secret(scope, slot, id)
            .map_err(|e| db_err("delete secret", e))?;
    }
    Ok(())
}

/// 读取 profile 的凭据（密码或 passphrase）；未配置返回 `Ok(None)`。
pub fn load_secret(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    record: &SshProfileRecord,
) -> Result<Option<String>, RemoteError> {
    keyring
        .load_scoped_ssh_secret(scope, record.secret_slot(), &record.id)
        .map_err(|e| db_err("load secret", e))
}

/// 组装前端 wire 形状（查询 keyring 判断 `has_secret`；失败按未配置处理）。
pub fn to_info(
    keyring: &ApiKeyStore,
    scope: &AccountScopeSnapshot,
    record: &SshProfileRecord,
) -> SshProfileInfo {
    let has_secret = keyring
        .load_scoped_ssh_secret(scope, record.secret_slot(), &record.id)
        .ok()
        .flatten()
        .is_some();
    SshProfileInfo {
        id: record.id.clone(),
        name: record.name.clone(),
        host: record.host.clone(),
        port: record.port,
        username: record.username.clone(),
        auth_method: record.auth_method.clone(),
        private_key_path: record.private_key_path.clone(),
        has_secret,
        created_at: record.created_at.clone(),
        updated_at: record.updated_at.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn req(name: &str) -> SshProfileSaveRequest {
        SshProfileSaveRequest {
            id: None,
            name: name.into(),
            host: "example.com".into(),
            port: 22,
            username: "dev".into(),
            auth_method: AUTH_METHOD_PASSWORD.into(),
            private_key_path: None,
            secret: None,
        }
    }

    fn store() -> ApiKeyStore {
        // 单测不触真实 keyring：删除档案时两个密钥槽都会去删一次，所以用内存钥匙串。
        ApiKeyStore::in_memory()
    }

    fn scope(root: &Path) -> AccountScopeSnapshot {
        AccountScopeSnapshot {
            auth_tenant_id: "local".into(),
            tenant_id: "default".into(),
            principal_key: "p2_test".into(),
            storage_tenant_key: "default".into(),
            storage_user_key: "hash".into(),
            hash_version: 2,
            user_id: "test".into(),
            user_hash: "hash".into(),
            user_root: root.to_path_buf(),
        }
    }

    #[test]
    fn save_list_get_delete_roundtrip() {
        let dir = tempdir().unwrap();
        let ks = store();
        let scope = scope(dir.path());
        let saved = save_profile(dir.path(), &ks, &scope, req("dev box")).expect("save");
        assert_eq!(saved.port, 22);

        let list = list_profiles(dir.path()).expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "dev box");

        let got = get_profile(dir.path(), &saved.id).expect("get");
        assert_eq!(got.host, "example.com");

        delete_profile(dir.path(), &ks, &scope, &saved.id).expect("delete");
        assert!(get_profile(dir.path(), &saved.id).is_err());
    }

    #[test]
    fn save_with_id_updates_and_keeps_created_at() {
        let dir = tempdir().unwrap();
        let ks = store();
        let scope = scope(dir.path());
        let first = save_profile(dir.path(), &ks, &scope, req("a")).unwrap();
        let mut update = req("renamed");
        update.id = Some(first.id.clone());
        update.port = 2222;
        let second = save_profile(dir.path(), &ks, &scope, update).unwrap();
        assert_eq!(second.id, first.id);
        assert_eq!(second.created_at, first.created_at);
        assert_eq!(second.port, 2222);
        assert_eq!(list_profiles(dir.path()).unwrap().len(), 1);
    }

    #[test]
    fn unknown_auth_method_is_rejected() {
        let dir = tempdir().unwrap();
        let ks = store();
        let scope = scope(dir.path());
        let mut bad = req("x");
        bad.auth_method = "agent".into();
        let err = save_profile(dir.path(), &ks, &scope, bad).unwrap_err();
        assert_eq!(err.code, codes::SSH_PROFILE_OP_FAILED);
    }

    #[test]
    fn secret_slot_follows_auth_method() {
        let mut rec = SshProfileRecord {
            id: "i".into(),
            name: "n".into(),
            host: "h".into(),
            port: 22,
            username: "u".into(),
            auth_method: AUTH_METHOD_PASSWORD.into(),
            private_key_path: None,
            created_at: "t".into(),
            updated_at: "t".into(),
        };
        assert_eq!(rec.secret_slot(), KEYRING_SLOT_SSH_PASSWORD);
        rec.auth_method = AUTH_METHOD_KEY.into();
        assert_eq!(rec.secret_slot(), KEYRING_SLOT_SSH_PASSPHRASE);
    }
}
