//! `system.db` schema（机器级）。

use super::migration::{open_and_migrate, write_schema_version};
use rusqlite::Connection;
use std::path::Path;

/// 当前 `system.db` schema 版本。定义在 `stabledge-storage-locator`（安装器据此拦截降级），
/// 新增迁移时去那里加一。
pub use stabledge_storage_locator::SYSTEM_SCHEMA_VERSION;

const MIGRATE_V0_TO_V1: &str = r"
CREATE TABLE IF NOT EXISTS app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
";

const MIGRATE_V1_TO_V2: &str = r"
CREATE TABLE IF NOT EXISTS user (
    user_id     TEXT PRIMARY KEY,
    user_hash   TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS device (
    device_id   TEXT PRIMARY KEY,
    created_at  TEXT NOT NULL
);
";

const MIGRATE_V2_TO_V3: &str = r"
ALTER TABLE user ADD COLUMN username TEXT;
ALTER TABLE user ADD COLUMN password_hash TEXT;
";

const MIGRATE_V3_TO_V4: &str = r"
CREATE TABLE IF NOT EXISTS active_identity (
    singleton       INTEGER PRIMARY KEY CHECK (singleton = 1),
    backend_user_id TEXT NOT NULL,
    tenant_id       TEXT NOT NULL,
    claimed_at      TEXT NOT NULL
);
";

const MIGRATE_V4_TO_V5: &str = r"
ALTER TABLE active_identity ADD COLUMN scope_user_id TEXT;
ALTER TABLE active_identity ADD COLUMN scope_tenant_id TEXT;
";

const MIGRATE_V5_TO_V6: &str = r"
CREATE TABLE IF NOT EXISTS identity_scope_alias (
    backend_user_id TEXT NOT NULL,
    tenant_id       TEXT NOT NULL,
    scope_user_id   TEXT NOT NULL,
    scope_tenant_id TEXT NOT NULL,
    linked_at       TEXT NOT NULL,
    PRIMARY KEY (backend_user_id, tenant_id)
);
";

/// 存储作用域的登录名归属。
///
/// 后端账号 ID 形态变更（整数 uid → user_uuid）后，JWT 不再携带旧 ID，本地唯一
/// 稳定的跨版本纽带是登录名。每次登录、以及删除 keyring 会话前都会记录一行，
/// 升级后凭登录名认领旧数据根，而不是从空目录开始。
const MIGRATE_V6_TO_V7: &str = r"
CREATE TABLE IF NOT EXISTS identity_scope_owner (
    username_lower  TEXT NOT NULL,
    scope_user_id   TEXT NOT NULL,
    scope_tenant_id TEXT NOT NULL,
    recorded_at     TEXT NOT NULL,
    PRIMARY KEY (username_lower, scope_user_id, scope_tenant_id)
);
";

/// 清理 0.4.0 首版作用域解析写下的跨租户同 ID 映射。
///
/// 该版本的解析器不检查"本账号在本租户下的目录是否已存在"，且上次身份/登录名认领
/// 都不看租户，多企业用户登录 A 企业会被映射到 B 企业或 `default` 租户下**同一个
/// 账号 ID** 的目录，表现为整份会话历史"丢失"。这样的映射没有任何合法来源（ID 形态
/// 变更时 `scope_user_id` 必然不等于 `backend_user_id`），直接删掉别名、把活动身份
/// 拨回本租户目录；数据本身一直在原目录，不需要搬动。
const MIGRATE_V7_TO_V8: &str = r"
DELETE FROM identity_scope_alias
 WHERE scope_user_id = backend_user_id
   AND scope_tenant_id <> tenant_id;
UPDATE active_identity
   SET scope_user_id = backend_user_id,
       scope_tenant_id = tenant_id
 WHERE scope_user_id = backend_user_id
   AND scope_tenant_id <> tenant_id;
";

const MIGRATE_V8_TO_V9: &str = r"
CREATE TABLE IF NOT EXISTS identity_scope_alias_v2 (
    auth_issuer        TEXT NOT NULL,
    stable_subject_id  TEXT NOT NULL,
    principal_kind     TEXT NOT NULL,
    auth_tenant_id     TEXT NOT NULL,
    principal_key      TEXT NOT NULL,
    storage_tenant_key TEXT NOT NULL,
    storage_user_key   TEXT NOT NULL,
    hash_version       INTEGER NOT NULL CHECK (hash_version IN (1, 2)),
    linked_at          TEXT NOT NULL,
    PRIMARY KEY (auth_issuer, stable_subject_id, auth_tenant_id),
    UNIQUE (auth_tenant_id, principal_key),
    UNIQUE (storage_tenant_key, storage_user_key)
);
";

const MIGRATE_V9_TO_V10: &str = r"
CREATE UNIQUE INDEX IF NOT EXISTS idx_identity_scope_alias_v2_storage_target
ON identity_scope_alias_v2(storage_tenant_key, storage_user_key);
";

/// 在同一事务里推进的 v1–v8（纯建表 / 加列 SQL，不含事务内无效的 PRAGMA）。
const BATCHED_STEPS: [(u32, &str); 8] = [
    (1, MIGRATE_V0_TO_V1),
    (2, MIGRATE_V1_TO_V2),
    (3, MIGRATE_V2_TO_V3),
    (4, MIGRATE_V3_TO_V4),
    (5, MIGRATE_V4_TO_V5),
    (6, MIGRATE_V5_TO_V6),
    (7, MIGRATE_V6_TO_V7),
    (8, MIGRATE_V7_TO_V8),
];
const BATCHED_STEPS_LAST_VERSION: u32 = BATCHED_STEPS[BATCHED_STEPS.len() - 1].0;

/// 打开 `config_dir/system.db` 并完成迁移。
pub fn open_system_db(config_dir: &Path) -> rusqlite::Result<Connection> {
    let db_path = config_dir.join(super::constants::SYSTEM_DB_FILE);
    let conn = open_and_migrate(&db_path, SYSTEM_SCHEMA_VERSION, |conn, current| {
        // v1–v8 原先逐条 autocommit，rollback journal + FULL 下每条都要 fsync，机械盘上首建要 2 秒多。
        // 并进一个事务：只 fsync 一次，中途被打断也停在进来时的版本，不再留半截。
        if current < BATCHED_STEPS_LAST_VERSION {
            let transaction = conn.unchecked_transaction()?;
            for (version, sql) in BATCHED_STEPS {
                if current < version {
                    transaction.execute_batch(sql)?;
                    write_schema_version(&transaction, version)?;
                }
            }
            transaction.commit()?;
        }
        if current < 9 {
            let transaction = conn.unchecked_transaction()?;
            transaction.execute_batch(MIGRATE_V8_TO_V9)?;
            write_schema_version(&transaction, 9)?;
            transaction.commit()?;
        }
        if current < 10 {
            let transaction = conn.unchecked_transaction()?;
            add_alias_v2_principal_kind_if_missing(&transaction)?;
            transaction.execute_batch(MIGRATE_V9_TO_V10)?;
            write_schema_version(&transaction, 10)?;
            transaction.commit()?;
        }
        Ok(())
    })?;
    repair_alias_v2_v10_schema(&conn)?;
    Ok(conn)
}

fn add_alias_v2_principal_kind_if_missing(conn: &Connection) -> rusqlite::Result<()> {
    let mut statement = conn.prepare("PRAGMA table_info(identity_scope_alias_v2)")?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !columns.iter().any(|column| column == "principal_kind") {
        conn.execute_batch(
            "ALTER TABLE identity_scope_alias_v2 \
             ADD COLUMN principal_kind TEXT NOT NULL DEFAULT 'unverified';",
        )?;
    }
    conn.execute(
        "UPDATE identity_scope_alias_v2 \
         SET principal_kind = CASE \
           WHEN auth_tenant_id = 'personal' THEN 'personal' \
           ELSE 'enterprise' \
         END \
         WHERE principal_kind = 'unverified'",
        [],
    )?;
    Ok(())
}

/// 修复曾被开发版错误标记为 v10、但仍保留 v9 表形状的数据库。
///
/// 版本号不能证明物理 schema 完整；启动读取 active identity 前必须完成此检查，
/// 否则缺列会让整个 AppState 初始化失败。修复只补列/索引，不移动任何用户数据。
fn repair_alias_v2_v10_schema(conn: &Connection) -> rusqlite::Result<()> {
    let missing_principal_kind = conn.query_row(
        "SELECT COUNT(*) = 0 FROM pragma_table_info('identity_scope_alias_v2') \
         WHERE name='principal_kind'",
        [],
        |row| row.get::<_, bool>(0),
    )?;
    let missing_storage_index = conn.query_row(
        "SELECT COUNT(*) = 0 FROM sqlite_master \
         WHERE type='index' AND name='idx_identity_scope_alias_v2_storage_target'",
        [],
        |row| row.get::<_, bool>(0),
    )?;
    let has_unverified_kind = !missing_principal_kind
        && conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM identity_scope_alias_v2 \
             WHERE principal_kind='unverified')",
            [],
            |row| row.get::<_, bool>(0),
        )?;
    if !missing_principal_kind && !missing_storage_index && !has_unverified_kind {
        return Ok(());
    }

    let transaction = conn.unchecked_transaction()?;
    add_alias_v2_principal_kind_if_missing(&transaction)?;
    transaction.execute_batch(MIGRATE_V9_TO_V10)?;
    transaction.commit()
}

#[cfg(test)]
#[path = "system_schema_fresh_tests.rs"]
mod fresh_tests;

#[cfg(test)]
mod tests {
    use super::super::migration::read_schema_version;
    use super::*;
    use crate::storage::db::SYSTEM_DB_FILE;
    use tempfile::tempdir;

    #[test]
    fn open_system_db_creates_v10_schema() {
        let dir = tempdir().unwrap();
        let conn = open_system_db(dir.path()).expect("open");
        assert_eq!(read_schema_version(&conn).unwrap(), 10);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master \
                 WHERE type='table' AND name='identity_scope_alias_v2'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn open_system_db_is_idempotent() {
        let dir = tempdir().unwrap();
        drop(open_system_db(dir.path()).unwrap());
        let conn = open_system_db(dir.path()).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 10);
    }

    #[test]
    fn repairs_mislabeled_v10_alias_table_before_identity_reads() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(SYSTEM_DB_FILE);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES('schema_version', '10');
             CREATE TABLE identity_scope_alias_v2(
               auth_issuer TEXT NOT NULL, stable_subject_id TEXT NOT NULL,
               auth_tenant_id TEXT NOT NULL, principal_key TEXT NOT NULL,
               storage_tenant_key TEXT NOT NULL,
               storage_user_key TEXT NOT NULL, hash_version INTEGER NOT NULL,
               linked_at TEXT NOT NULL,
               PRIMARY KEY(auth_issuer, stable_subject_id, auth_tenant_id),
               UNIQUE(auth_tenant_id, principal_key),
               UNIQUE(storage_tenant_key, storage_user_key)
             );
             INSERT INTO identity_scope_alias_v2 VALUES
               ('issuer','subject','personal','p2_subject','personal','p2_subject',2,'t');",
        )
        .unwrap();
        drop(conn);

        let conn = open_system_db(dir.path()).expect("repair mislabeled v10 schema");
        assert_eq!(read_schema_version(&conn).unwrap(), 10);
        assert_eq!(
            conn.query_row(
                "SELECT principal_kind FROM identity_scope_alias_v2 \
                 WHERE stable_subject_id='subject'",
                [],
                |row| row.get::<_, String>(0),
            )
            .unwrap(),
            "personal"
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master \
                 WHERE type='index' AND name='idx_identity_scope_alias_v2_storage_target'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn alias_v2_rejects_multiple_principals_for_one_storage_target() {
        let dir = tempdir().unwrap();
        let conn = open_system_db(dir.path()).unwrap();
        conn.execute(
            "INSERT INTO identity_scope_alias_v2 VALUES \
             (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "issuer",
                "subject-a",
                "personal",
                "tenant",
                "p2_a",
                "tenant",
                "u1",
                2,
                "t"
            ],
        )
        .unwrap();
        let error = conn
            .execute(
                "INSERT INTO identity_scope_alias_v2 VALUES \
                 (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                rusqlite::params![
                    "issuer",
                    "subject-b",
                    "personal",
                    "tenant",
                    "p2_b",
                    "tenant",
                    "u1",
                    2,
                    "t"
                ],
            )
            .expect_err("physical target must have exactly one owner");
        assert!(error.to_string().contains("UNIQUE constraint failed"));
    }

    #[test]
    fn v10_uniqueness_failure_keeps_v9_version_and_rows() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(SYSTEM_DB_FILE);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES('schema_version', '9');
             CREATE TABLE identity_scope_alias_v2(
               auth_issuer TEXT NOT NULL, stable_subject_id TEXT NOT NULL,
               auth_tenant_id TEXT NOT NULL, principal_key TEXT NOT NULL,
               storage_tenant_key TEXT NOT NULL,
               storage_user_key TEXT NOT NULL, hash_version INTEGER NOT NULL,
               linked_at TEXT NOT NULL,
               PRIMARY KEY(auth_issuer, stable_subject_id, auth_tenant_id),
               UNIQUE(auth_tenant_id, principal_key)
             );
             INSERT INTO identity_scope_alias_v2 VALUES
               ('issuer','a','tenant','p2_a','tenant','shared',2,'t'),
               ('issuer','b','tenant','p2_b','tenant','shared',2,'t');",
        )
        .unwrap();
        drop(conn);

        open_system_db(dir.path()).expect_err("duplicate physical owners must stop migration");

        let conn = Connection::open(&path).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 9);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM pragma_table_info('identity_scope_alias_v2') \
                 WHERE name='principal_kind'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0,
            "column addition must roll back with the failed unique index"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM identity_scope_alias_v2", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            2
        );
    }

    /// 0.4.0 首版把多企业用户映射到了别的租户下同一账号 ID 的目录；v8 迁移必须
    /// 删掉这些别名并把活动身份拨回本租户，同时不能碰 ID 形态变更产生的合法别名。
    #[test]
    fn v8_drops_cross_tenant_same_id_aliases_but_keeps_legacy_id_links() {
        let dir = tempdir().unwrap();
        {
            let conn = open_system_db(dir.path()).unwrap();
            conn.execute_batch(
                "INSERT INTO identity_scope_alias VALUES \
                   ('uuid-a', 'company-a', 'uuid-a', 'default', 't'), \
                   ('uuid-a', 'company-b', 'uuid-a', 'company-b', 't'), \
                   ('uuid-b', 'company-a', '412', 'default', 't'); \
                 INSERT INTO active_identity \
                   (singleton, backend_user_id, tenant_id, scope_user_id, scope_tenant_id, claimed_at) \
                   VALUES (1, 'uuid-a', 'company-a', 'uuid-a', 'default', 't');",
            )
            .unwrap();
            write_schema_version(&conn, 7).unwrap();
        }

        let conn = open_system_db(dir.path()).unwrap();
        assert_eq!(read_schema_version(&conn).unwrap(), 10);
        let mut aliases: Vec<(String, String, String, String)> = conn
            .prepare(
                "SELECT backend_user_id, tenant_id, scope_user_id, scope_tenant_id \
                 FROM identity_scope_alias ORDER BY backend_user_id, tenant_id",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        aliases.sort();
        assert_eq!(
            aliases,
            vec![
                (
                    "uuid-a".into(),
                    "company-b".into(),
                    "uuid-a".into(),
                    "company-b".into()
                ),
                (
                    "uuid-b".into(),
                    "company-a".into(),
                    "412".into(),
                    "default".into()
                ),
            ]
        );
        let active: (String, String) = conn
            .query_row(
                "SELECT scope_user_id, scope_tenant_id FROM active_identity WHERE singleton = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(active, ("uuid-a".into(), "company-a".into()));
    }
}
