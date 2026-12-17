//! v66 迁移：从 v65 升上来时原有数据（含凭据注册行）保留、两张表的列与索引齐全、重复执行幂等、
//! 组名大小写不敏感唯一、一个变量最多属于一个组、删组级联删成员、开库契约缺索引即失败，
//! 以及紧接 v65 的守护（「最高一步」守护已挪到 v67 的 `plugin_agent_run_version_tests.rs`）。

use super::*;
use crate::storage::db::migration::read_schema_version;
use crate::storage::db::open_user_db;
use crate::storage::db::thread_schedule::SCHEMA_VERSION_THREAD_SCHEDULE;
use crate::storage::db::user_schema::USER_SCHEMA_VERSION;
use tempfile::tempdir;

const TENANT: &str = "tenant-q84";
const PRINCIPAL: &str = "p2_q84_user";

fn columns(conn: &Connection, table: &str) -> Vec<String> {
    conn.prepare("SELECT name FROM pragma_table_info(?1)")
        .unwrap()
        .query_map([table], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn insert_group(conn: &Connection, group_id: &str, name: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT INTO secret_env_group (auth_tenant_id, principal_key, group_id, name, source, \
         created_at_ms, updated_at_ms) VALUES (?1, ?2, ?3, ?4, 'settings', 1, 1)",
        rusqlite::params![TENANT, PRINCIPAL, group_id, name],
    )
}

fn insert_member(conn: &Connection, group_id: &str, var: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT INTO secret_env_group_member (auth_tenant_id, principal_key, group_id, var_name, \
         position) VALUES (?1, ?2, ?3, ?4, 0)",
        rusqlite::params![TENANT, PRINCIPAL, group_id, var],
    )
}

/// 把一个完整的新库退回 v65 的样子：去掉本迁移建的两张表，版本号写回 65。
fn downgrade_to_v65(conn: &Connection) {
    conn.execute_batch(&format!(
        "DROP TABLE {TABLE_SECRET_ENV_GROUP_MEMBER}; DROP TABLE {TABLE_SECRET_ENV_GROUP};"
    ))
    .unwrap();
    write_schema_version(conn, SCHEMA_VERSION_THREAD_SCHEDULE).unwrap();
}

/// v66 不是最新一步：常量之间的关系在编译期就校验。
const _: () = assert!(SCHEMA_VERSION_SECRET_ENV_GROUP < USER_SCHEMA_VERSION);

/// v66 紧接 v65；「最高一步」守护在 v68 的
/// `power_pack_version_tests::power_pack_is_the_latest_user_schema_step`。
#[test]
fn secret_env_group_follows_thread_schedule() {
    assert_eq!(
        SCHEMA_VERSION_SECRET_ENV_GROUP,
        SCHEMA_VERSION_THREAD_SCHEDULE + 1
    );
}

#[test]
fn opening_a_v65_database_upgrades_and_keeps_existing_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    conn.execute(
        "INSERT INTO runtime_state (key, value) VALUES ('q84-keep', 'v')",
        [],
    )
    .unwrap();
    downgrade_to_v65(&conn);
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_THREAD_SCHEDULE
    );
    let registry_before = count(&conn, "credential_registry");
    drop(conn);

    let reopened = open_user_db(dir.path()).unwrap();
    assert_eq!(read_schema_version(&reopened).unwrap(), USER_SCHEMA_VERSION);
    assert_eq!(count(&reopened, "credential_registry"), registry_before);
    let kept: String = reopened
        .query_row(
            "SELECT value FROM runtime_state WHERE key = 'q84-keep'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(kept, "v");
    assert_eq!(
        columns(&reopened, TABLE_SECRET_ENV_GROUP),
        SECRET_ENV_GROUP_COLUMNS
    );
    assert_eq!(
        columns(&reopened, TABLE_SECRET_ENV_GROUP_MEMBER),
        SECRET_ENV_GROUP_MEMBER_COLUMNS
    );
    verify_schema(&reopened).unwrap();
    // 只建表：升级后两张表都是空的，转换在第一次访问该作用域时才做。
    assert_eq!(count(&reopened, TABLE_SECRET_ENV_GROUP), 0);
    assert_eq!(count(&reopened, TABLE_SECRET_ENV_GROUP_MEMBER), 0);
}

/// 连续跑两次不报错、本表已有数据不变（迁移只做加法）。
#[test]
fn migration_runs_twice_and_keeps_group_rows() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_group(&conn, "g1", "服务器登录").unwrap();
    insert_member(&conn, "g1", "SSH_HOST").unwrap();
    migrate_v65_to_v66(&conn).unwrap();
    migrate_v65_to_v66(&conn).unwrap();
    assert_eq!(
        read_schema_version(&conn).unwrap(),
        SCHEMA_VERSION_SECRET_ENV_GROUP
    );
    assert_eq!(count(&conn, TABLE_SECRET_ENV_GROUP), 1);
    assert_eq!(count(&conn, TABLE_SECRET_ENV_GROUP_MEMBER), 1);
    let description: String = conn
        .query_row("SELECT description FROM secret_env_group", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(description, "");
}

#[test]
fn group_names_are_unique_case_insensitively_within_a_scope() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    insert_group(&conn, "g1", "Aliyun OSS").unwrap();
    assert!(insert_group(&conn, "g2", "aliyun oss").is_err());
    conn.execute(
        "INSERT INTO secret_env_group (auth_tenant_id, principal_key, group_id, name, source, \
         created_at_ms, updated_at_ms) VALUES ('other-tenant', ?1, 'g3', 'aliyun oss', 'request', 1, 1)",
        [PRINCIPAL],
    )
    .unwrap();
    assert!(conn
        .execute(
            "INSERT INTO secret_env_group (auth_tenant_id, principal_key, group_id, name, source, \
             created_at_ms, updated_at_ms) VALUES (?1, ?2, 'g4', 'x', 'bogus', 1, 1)",
            rusqlite::params![TENANT, PRINCIPAL],
        )
        .is_err());
}

#[test]
fn a_variable_belongs_to_at_most_one_group_and_dissolve_cascades() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    // 外键约束只作兜底（store 解散组时显式删成员）；这里显式打开，结果不依赖编译期默认值。
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    insert_group(&conn, "g1", "A").unwrap();
    insert_group(&conn, "g2", "B").unwrap();
    insert_member(&conn, "g1", "SHARED_KEY").unwrap();
    assert!(insert_member(&conn, "g2", "SHARED_KEY").is_err());
    assert!(insert_member(&conn, "missing", "ORPHAN_KEY").is_err());
    conn.execute("DELETE FROM secret_env_group WHERE group_id = 'g1'", [])
        .unwrap();
    assert_eq!(count(&conn, TABLE_SECRET_ENV_GROUP_MEMBER), 0);
}

#[test]
fn schema_contract_fails_when_member_index_missing() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    verify_schema(&conn).unwrap();
    conn.execute_batch(&format!(
        "DROP INDEX {INDEX_SECRET_ENV_GROUP_MEMBER_GROUP};"
    ))
    .unwrap();
    assert!(verify_schema(&conn).is_err());
}
