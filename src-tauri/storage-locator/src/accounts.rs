//! 只读枚举所有账号目录与可读的显示名（安装器判断「其他账号的数据是否太新」用）。
//!
//! 显示名的来源与宿主「数据找回」扫描（`commands/data_recovery/scan.rs`）一致：
//! `identity_scope_owner` 按 `recorded_at` 取最新登录名；本地账号取 `user.username`。
//! `user` 表只选 `user_id, username` 两列，不引用任何凭据列。

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use crate::layout::{
    tenant_user_root, user_id_to_hash, DEFAULT_TENANT_ID, SYSTEM_DB_FILE, TENANTS, USERS,
    USER_DB_FILE,
};
use crate::locate::LocateError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountDir {
    pub tenant_id: String,
    pub user_hash: String,
    pub user_root: PathBuf,
}

fn child_dirs(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|entry| Some((entry.file_name().into_string().ok()?, entry.path())))
        .collect();
    dirs.sort();
    dirs
}

/// `<config_dir>/tenants/*/users/*` 中含 `user.db` 文件的目录，按 tenant、user 排序。
pub fn list_account_dirs(config_dir: &Path) -> Vec<AccountDir> {
    child_dirs(&config_dir.join(TENANTS))
        .into_iter()
        .flat_map(|(tenant_id, tenant_dir)| {
            child_dirs(&tenant_dir.join(USERS))
                .into_iter()
                .filter(|(_, user_dir)| user_dir.join(USER_DB_FILE).is_file())
                .map(move |(user_hash, _)| AccountDir {
                    user_root: tenant_user_root(config_dir, &tenant_id, &user_hash),
                    tenant_id: tenant_id.clone(),
                    user_hash,
                })
        })
        .collect()
}

fn q(error: rusqlite::Error) -> LocateError {
    LocateError::Query(error.to_string())
}

fn table_exists(conn: &Connection, name: &str) -> Result<bool, LocateError> {
    conn.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1")
        .and_then(|mut s| s.exists([name]))
        .map_err(q)
}

fn rows<T>(
    conn: &Connection,
    sql: &str,
    map: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> Result<Vec<T>, LocateError> {
    let mut statement = conn.prepare(sql).map_err(q)?;
    let collected = statement
        .query_map([], map)
        .map_err(q)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(q);
    collected
}

/// 账号目录（`user_root`）→ 显示名。`system.db` 不存在时返回空表。
///
/// 后端账号同时按旧形状（scope 字段求 hash）与 v2 别名（`stable_subject_id`、`auth_tenant_id`
/// 与 scope 字段相同时的存储键）登记，两种目录形状都能对上。
pub fn account_display_names(config_dir: &Path) -> Result<HashMap<PathBuf, String>, LocateError> {
    let path = config_dir.join(SYSTEM_DB_FILE);
    let mut names = HashMap::new();
    if !path.is_file() {
        return Ok(names);
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| LocateError::Open(e.to_string()))?;
    if table_exists(&conn, "user")? {
        let local = rows(
            &conn,
            "SELECT user_id, username FROM user WHERE username IS NOT NULL",
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )?;
        for (user_id, username) in local {
            let root = tenant_user_root(config_dir, DEFAULT_TENANT_ID, &user_id_to_hash(&user_id));
            names.insert(root, username);
        }
    }
    let aliases: HashMap<(String, String), (String, String)> =
        if table_exists(&conn, "identity_scope_alias_v2")? {
            rows(
                &conn,
                "SELECT stable_subject_id, auth_tenant_id, storage_tenant_key, storage_user_key \
                 FROM identity_scope_alias_v2",
                |row| {
                    Ok((
                        (row.get::<_, String>(0)?, row.get::<_, String>(1)?),
                        (row.get::<_, String>(2)?, row.get::<_, String>(3)?),
                    ))
                },
            )?
            .into_iter()
            .collect()
        } else {
            HashMap::new()
        };
    if table_exists(&conn, "identity_scope_owner")? {
        let owners = rows(
            &conn,
            "SELECT username_lower, scope_user_id, scope_tenant_id FROM identity_scope_owner \
             ORDER BY recorded_at",
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )?;
        for (username, scope_user_id, scope_tenant_id) in owners {
            let legacy = tenant_user_root(
                config_dir,
                &scope_tenant_id,
                &user_id_to_hash(&scope_user_id),
            );
            names.insert(legacy, username.clone());
            if let Some((tenant_key, user_key)) = aliases.get(&(scope_user_id, scope_tenant_id)) {
                names.insert(tenant_user_root(config_dir, tenant_key, user_key), username);
            }
        }
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch_user_db(root: &Path) {
        std::fs::create_dir_all(root).unwrap();
        std::fs::write(root.join(USER_DB_FILE), b"").unwrap();
    }

    #[test]
    fn lists_only_dirs_with_user_db() {
        let dir = tempfile::tempdir().unwrap();
        let a = tenant_user_root(dir.path(), "t1", "u1");
        let b = tenant_user_root(dir.path(), "default", "u2");
        touch_user_db(&a);
        touch_user_db(&b);
        std::fs::create_dir_all(tenant_user_root(dir.path(), "t1", "empty")).unwrap();
        std::fs::write(dir.path().join(TENANTS).join("stray.txt"), b"x").unwrap();
        let found = list_account_dirs(dir.path());
        assert_eq!(
            found,
            vec![
                AccountDir {
                    tenant_id: "default".into(),
                    user_hash: "u2".into(),
                    user_root: b
                },
                AccountDir {
                    tenant_id: "t1".into(),
                    user_hash: "u1".into(),
                    user_root: a
                },
            ]
        );
        assert!(list_account_dirs(&dir.path().join("missing")).is_empty());
    }

    #[test]
    fn names_from_local_owner_and_v2_alias() {
        let dir = tempfile::tempdir().unwrap();
        let conn = Connection::open(dir.path().join(SYSTEM_DB_FILE)).unwrap();
        conn.execute_batch(
            "CREATE TABLE user(user_id TEXT, username TEXT, password_hash TEXT, created_at TEXT);
             CREATE TABLE identity_scope_owner(username_lower TEXT, scope_user_id TEXT,
               scope_tenant_id TEXT, recorded_at TEXT);
             CREATE TABLE identity_scope_alias_v2(stable_subject_id TEXT, auth_tenant_id TEXT,
               storage_tenant_key TEXT, storage_user_key TEXT);
             INSERT INTO user VALUES('0123456789abcdef9999','jmm','h','1');
             INSERT INTO identity_scope_owner VALUES('old@acme.cn','fedcba9876543210ffff','t1','1');
             INSERT INTO identity_scope_owner VALUES('new@acme.cn','fedcba9876543210ffff','t1','2');
             INSERT INTO identity_scope_alias_v2 VALUES('fedcba9876543210ffff','t1','tk','uk');",
        )
        .unwrap();
        drop(conn);
        let names = account_display_names(dir.path()).unwrap();
        let get = |t: &str, u: &str| names.get(&tenant_user_root(dir.path(), t, u)).cloned();
        assert_eq!(get("default", "0123456789abcdef").as_deref(), Some("jmm"));
        assert_eq!(
            get("t1", "fedcba9876543210").as_deref(),
            Some("new@acme.cn")
        );
        assert_eq!(get("tk", "uk").as_deref(), Some("new@acme.cn"));
        assert_eq!(names.len(), 3);
    }

    #[test]
    fn missing_system_db_has_no_names() {
        let dir = tempfile::tempdir().unwrap();
        assert!(account_display_names(dir.path()).unwrap().is_empty());
    }
}
