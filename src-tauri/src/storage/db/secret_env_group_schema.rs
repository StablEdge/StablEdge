//! 密钥变量命名分组（v66 起，表 `secret_env_group` / `secret_env_group_member`，Q-84）。
//!
//! 长期用户数据：以后每次库升级都不得丢失或重建（迁移只做加法）。读写规则在
//! `security::secret_env::group`；本文件只管表结构、迁移与开库契约。v65 是 `thread_schedule`，本迁移占 v66。
//!
//! 作用域列与 `credential_registry` 一致（`auth_tenant_id` + `principal_key`）。成员表主键是
//! `(作用域, var_name)`：一个变量最多属于一个组；「未分组」是虚拟组，不建行。组名在作用域内
//! 大小写不敏感唯一（`COLLATE NOCASE`）。旧 `index.json` 的 `group` 串按作用域懒转换进这两张表
//! （见 `security::secret_env::group::migrate`），v66 这一步只建表，不读也不改任何已有数据。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

pub const TABLE_SECRET_ENV_GROUP: &str = "secret_env_group";
pub const TABLE_SECRET_ENV_GROUP_MEMBER: &str = "secret_env_group_member";
/// 与 `CREATE_SECRET_ENV_GROUP` 同步维护；开库校验与读写共用这份列序。
pub const SECRET_ENV_GROUP_COLUMNS: &[&str] = &[
    "auth_tenant_id",
    "principal_key",
    "group_id",
    "name",
    "description",
    "source",
    "created_at_ms",
    "updated_at_ms",
];
pub const SECRET_ENV_GROUP_MEMBER_COLUMNS: &[&str] = &[
    "auth_tenant_id",
    "principal_key",
    "group_id",
    "var_name",
    "position",
];
pub const INDEX_SECRET_ENV_GROUP_MEMBER_GROUP: &str = "idx_secret_env_group_member_group";

/// 组的来源：对话卡片录入 / 设置页 / 从旧 `index.json` 转换。
pub const GROUP_SOURCE_REQUEST: &str = "request";
pub const GROUP_SOURCE_SETTINGS: &str = "settings";
pub const GROUP_SOURCE_MIGRATED: &str = "migrated";

pub(super) const SECRET_ENV_GROUP_TABLE_CONTRACTS: &[(&str, &[&str])] = &[
    (TABLE_SECRET_ENV_GROUP, SECRET_ENV_GROUP_COLUMNS),
    (
        TABLE_SECRET_ENV_GROUP_MEMBER,
        SECRET_ENV_GROUP_MEMBER_COLUMNS,
    ),
];
pub(super) const SECRET_ENV_GROUP_INDEX_CONTRACTS: &[&str] = &[INDEX_SECRET_ENV_GROUP_MEMBER_GROUP];

/// 本表迁移写入的 user.db 版本号（v65 是 thread_schedule）。
pub const SCHEMA_VERSION_SECRET_ENV_GROUP: u32 = 66;

const CREATE_SECRET_ENV_GROUP: &str = r"
CREATE TABLE IF NOT EXISTS secret_env_group (
    auth_tenant_id TEXT NOT NULL,
    principal_key  TEXT NOT NULL,
    group_id       TEXT NOT NULL,
    name           TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL CHECK (source IN ('request', 'settings', 'migrated')),
    created_at_ms  INTEGER NOT NULL,
    updated_at_ms  INTEGER NOT NULL,
    PRIMARY KEY (auth_tenant_id, principal_key, group_id),
    UNIQUE (auth_tenant_id, principal_key, name COLLATE NOCASE)
);
CREATE TABLE IF NOT EXISTS secret_env_group_member (
    auth_tenant_id TEXT NOT NULL,
    principal_key  TEXT NOT NULL,
    group_id       TEXT NOT NULL,
    var_name       TEXT NOT NULL,
    position       INTEGER NOT NULL,
    PRIMARY KEY (auth_tenant_id, principal_key, var_name),
    FOREIGN KEY (auth_tenant_id, principal_key, group_id)
        REFERENCES secret_env_group (auth_tenant_id, principal_key, group_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_secret_env_group_member_group
    ON secret_env_group_member(auth_tenant_id, principal_key, group_id);
";

/// v66：只建表与索引，`IF NOT EXISTS` 保证重复执行不报错、不动已有数据。
pub(super) fn migrate_v65_to_v66(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_SECRET_ENV_GROUP)?;
    write_schema_version(&tx, SCHEMA_VERSION_SECRET_ENV_GROUP)?;
    tx.commit()
}

/// 开库校验：两张表的列与成员索引，缺任何一项 fail-fast（与主契约同口径）。
pub(super) fn verify_schema(conn: &Connection) -> rusqlite::Result<()> {
    super::schema_contract_verify::verify_contracts(
        conn,
        SECRET_ENV_GROUP_TABLE_CONTRACTS,
        SECRET_ENV_GROUP_INDEX_CONTRACTS,
    )
}

#[cfg(test)]
#[path = "secret_env_group_schema_tests.rs"]
mod tests;
