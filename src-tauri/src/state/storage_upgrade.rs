//! 启动前判断是否有库要做数据转换，决定 setup 是否改走后台初始化 + 升级页。
//!
//! 不解析当前账号（那一步会迁移旧目录、认领目录，有副作用），直接只读扫描
//! `tenants/*/users/*/user.db` 的版本号。命中的不一定是当前账号，代价只是升级页一闪而过。

use super::paths::{TENANTS, USERS};
use crate::storage::data_root;
use std::path::Path;

pub fn storage_upgrade_pending() -> bool {
    pending_under(&data_root::config_dir())
}

pub(super) fn pending_under(config_dir: &Path) -> bool {
    let Ok(tenants) = std::fs::read_dir(config_dir.join(TENANTS)) else {
        return false;
    };
    tenants.flatten().any(|tenant| {
        std::fs::read_dir(tenant.path().join(USERS))
            .map(|users| {
                users.flatten().any(|user| {
                    crate::storage::db::user_schema::needs_data_conversion(&user.path())
                })
            })
            .unwrap_or(false)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::constants::USER_DB_FILE;
    use rusqlite::Connection;

    fn user_db(config_dir: &Path, tenant: &str, user: &str, version: &str) {
        let root = config_dir.join(TENANTS).join(tenant).join(USERS).join(user);
        std::fs::create_dir_all(&root).unwrap();
        Connection::open(root.join(USER_DB_FILE))
            .unwrap()
            .execute_batch(&format!(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO app_meta VALUES ('schema_version', '{version}');"
            ))
            .unwrap();
    }

    #[test]
    fn detects_any_account_that_still_needs_conversion() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!pending_under(dir.path()));
        let current = crate::storage::db::user_schema::USER_SCHEMA_VERSION.to_string();
        user_db(dir.path(), "a", "u1", &current);
        assert!(!pending_under(dir.path()));
        user_db(dir.path(), "b", "u2", "49");
        assert!(pending_under(dir.path()));
    }
}
