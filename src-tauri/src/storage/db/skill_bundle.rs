//! Skill 合集（v64 起，表 `skill_bundle` / `skill_bundle_member`；关联表见 `skill_ability_link`）。
//!
//! 合集只是若干已装 Skill 的分组：成员行按 `skill_uuid` 指向 `skill_registry`，一个 Skill 最多属于
//! 一个合集（`skill_uuid UNIQUE`）。写入只经宿主批量安装 / 合集卸载 / 单个卸载事务。
//! v63 是 `thread_error_notice`，本迁移占 v64，同时建 `skill_ability_link`（同一事务）。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::migration::write_schema_version;
use super::skill_ability_link::{
    CREATE_SKILL_ABILITY_LINK, INDEX_SKILL_ABILITY_LINK_TARGET, SKILL_ABILITY_LINK_COLUMNS,
    TABLE_SKILL_ABILITY_LINK,
};

pub const TABLE_SKILL_BUNDLE: &str = "skill_bundle";
pub const TABLE_SKILL_BUNDLE_MEMBER: &str = "skill_bundle_member";
/// 与 `CREATE_SKILL_BUNDLE` 同步维护；`user_schema_contract` 用它校验已迁移库的列。
pub const SKILL_BUNDLE_COLUMNS: &[&str] = &[
    "bundle_id",
    "name",
    "kind",
    "source_type",
    "source_ref",
    "installed_at",
    "updated_at",
];
pub const SKILL_BUNDLE_MEMBER_COLUMNS: &[&str] = &["bundle_id", "skill_uuid", "skill_name"];
pub const INDEX_SKILL_BUNDLE_MEMBER_BUNDLE: &str = "idx_skill_bundle_member_bundle";

/// `skill_bundle.kind` 的取值：来源是 CLI 自带目录 / 本地目录 / 仓库，或用户把已装 Skill
/// 手动并成的合集（`manual`，Q403）。`kind` 是无 CHECK 约束的 TEXT 列，新增取值不需要迁移。
pub const BUNDLE_KIND_CLI: &str = "cli";
pub const BUNDLE_KIND_DIRECTORY: &str = "directory";
pub const BUNDLE_KIND_REPO: &str = "repo";
pub const BUNDLE_KIND_MANUAL: &str = "manual";
pub const BUNDLE_KINDS: &[&str] = &[
    BUNDLE_KIND_CLI,
    BUNDLE_KIND_DIRECTORY,
    BUNDLE_KIND_REPO,
    BUNDLE_KIND_MANUAL,
];

/// v64 三张表的列与索引契约；开库校验时紧跟 `verify_user_db_schema` 执行（见 [`verify_schema`]）。
pub(super) const SKILL_BUNDLE_TABLE_CONTRACTS: &[(&str, &[&str])] = &[
    (TABLE_SKILL_BUNDLE, SKILL_BUNDLE_COLUMNS),
    (TABLE_SKILL_BUNDLE_MEMBER, SKILL_BUNDLE_MEMBER_COLUMNS),
    (TABLE_SKILL_ABILITY_LINK, SKILL_ABILITY_LINK_COLUMNS),
];
pub(super) const SKILL_BUNDLE_INDEX_CONTRACTS: &[&str] = &[
    INDEX_SKILL_BUNDLE_MEMBER_BUNDLE,
    INDEX_SKILL_ABILITY_LINK_TARGET,
];

/// 本表迁移写入的 user.db 版本号（v63 是 thread_error_notice）。
pub const SCHEMA_VERSION_SKILL_BUNDLE: u32 = 64;

const CREATE_SKILL_BUNDLE: &str = r"
CREATE TABLE IF NOT EXISTS skill_bundle (
    bundle_id    TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    source_type  TEXT NOT NULL,
    source_ref   TEXT NOT NULL DEFAULT '',
    installed_at INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_bundle_member (
    bundle_id  TEXT NOT NULL,
    skill_uuid TEXT NOT NULL UNIQUE,
    skill_name TEXT NOT NULL,
    PRIMARY KEY (bundle_id, skill_uuid)
);
CREATE INDEX IF NOT EXISTS idx_skill_bundle_member_bundle
    ON skill_bundle_member(bundle_id);
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillBundleRecord {
    pub bundle_id: String,
    pub name: String,
    pub kind: String,
    pub source_type: String,
    pub source_ref: String,
    /// 毫秒时间戳（与 `skill_registry.installed_at` 同单位）。
    pub installed_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillBundleMemberRecord {
    pub bundle_id: String,
    pub skill_uuid: String,
    pub skill_name: String,
}

/// v64：只建表（含 `skill_ability_link`），`IF NOT EXISTS` 保证重复执行不报错、不动已有数据。
pub(super) fn migrate_v63_to_v64(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute_batch(CREATE_SKILL_BUNDLE)?;
    tx.execute_batch(CREATE_SKILL_ABILITY_LINK)?;
    write_schema_version(&tx, SCHEMA_VERSION_SKILL_BUNDLE)?;
    tx.commit()
}

const MASTER_EXISTS_SQL: &str = "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type=?1 AND name=?2";
const COLUMN_EXISTS_SQL: &str = "SELECT COUNT(*) > 0 FROM pragma_table_info(?1) WHERE name=?2";
const SCHEMA_MISMATCH_PREFIX: &str = "USER_DB_SCHEMA_MISMATCH";

/// 与 `user_schema_contract::verify_user_db_schema` 同口径：缺表 / 缺列 / 缺索引都 fail-fast。
pub(super) fn verify_schema(conn: &Connection) -> rusqlite::Result<()> {
    let exists = |sql: &str, a: &str, b: &str| -> rusqlite::Result<bool> {
        conn.query_row(sql, [a, b], |row| row.get(0))
    };
    let mismatch = |detail: String| {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_SCHEMA),
            Some(format!("{SCHEMA_MISMATCH_PREFIX}: {detail}")),
        )
    };
    for (table, columns) in SKILL_BUNDLE_TABLE_CONTRACTS {
        if !exists(MASTER_EXISTS_SQL, "table", table)? {
            return Err(mismatch(format!("missing table {table}")));
        }
        for column in *columns {
            if !exists(COLUMN_EXISTS_SQL, table, column)? {
                return Err(mismatch(format!("missing column {table}.{column}")));
            }
        }
    }
    for index in SKILL_BUNDLE_INDEX_CONTRACTS {
        if !exists(MASTER_EXISTS_SQL, "index", index)? {
            return Err(mismatch(format!("missing index {index}")));
        }
    }
    Ok(())
}

const BUNDLE_SELECT: &str = "SELECT bundle_id, name, kind, source_type, source_ref, installed_at, \
     updated_at FROM skill_bundle";

fn row_to_bundle(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillBundleRecord> {
    Ok(SkillBundleRecord {
        bundle_id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        source_type: row.get(3)?,
        source_ref: row.get(4)?,
        installed_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn row_to_member(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillBundleMemberRecord> {
    Ok(SkillBundleMemberRecord {
        bundle_id: row.get(0)?,
        skill_uuid: row.get(1)?,
        skill_name: row.get(2)?,
    })
}

/// 写入前校验 `kind` 必须是 [`BUNDLE_KINDS`] 之一，否则按约束失败返回、不落库。
pub fn insert_bundle(conn: &Connection, record: &SkillBundleRecord) -> rusqlite::Result<()> {
    if !BUNDLE_KINDS.contains(&record.kind.as_str()) {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
            Some(format!("unknown skill_bundle.kind '{}'", record.kind)),
        ));
    }
    conn.execute(
        "INSERT INTO skill_bundle \
         (bundle_id, name, kind, source_type, source_ref, installed_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            record.bundle_id,
            record.name,
            record.kind,
            record.source_type,
            record.source_ref,
            record.installed_at,
            record.updated_at
        ],
    )?;
    Ok(())
}

pub fn get_bundle(
    conn: &Connection,
    bundle_id: &str,
) -> rusqlite::Result<Option<SkillBundleRecord>> {
    conn.query_row(
        &format!("{BUNDLE_SELECT} WHERE bundle_id = ?1"),
        [bundle_id],
        row_to_bundle,
    )
    .optional()
}

/// 按安装时间、名字排序，保证列表稳定。
pub fn list_bundles(conn: &Connection) -> rusqlite::Result<Vec<SkillBundleRecord>> {
    let mut stmt = conn.prepare(&format!("{BUNDLE_SELECT} ORDER BY installed_at, name"))?;
    let rows = stmt.query_map([], row_to_bundle)?;
    rows.collect()
}

pub fn touch_bundle(conn: &Connection, bundle_id: &str, updated_at: i64) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE skill_bundle SET updated_at = ?2 WHERE bundle_id = ?1",
        params![bundle_id, updated_at],
    )?;
    Ok(changed > 0)
}

/// 改名并刷新 `updated_at`；返回是否改到合集行。
pub fn rename_bundle(
    conn: &Connection,
    bundle_id: &str,
    name: &str,
    updated_at: i64,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE skill_bundle SET name = ?2, updated_at = ?3 WHERE bundle_id = ?1",
        params![bundle_id, name, updated_at],
    )?;
    Ok(changed > 0)
}

/// 删除合集、全部成员行和合集自身（owner_kind=bundle）的关联行；返回是否删到合集行。
/// 成员 Skill（owner_kind=skill）的关联行由调用方按成员另删。
pub fn delete_bundle(conn: &Connection, bundle_id: &str) -> rusqlite::Result<bool> {
    conn.execute(
        "DELETE FROM skill_bundle_member WHERE bundle_id = ?1",
        [bundle_id],
    )?;
    let changed = conn.execute("DELETE FROM skill_bundle WHERE bundle_id = ?1", [bundle_id])?;
    super::skill_ability_link::delete_links_for_owner(
        conn,
        super::skill_ability_link::OWNER_KIND_BUNDLE,
        bundle_id,
    )?;
    Ok(changed > 0)
}

pub fn members_of(
    conn: &Connection,
    bundle_id: &str,
) -> rusqlite::Result<Vec<SkillBundleMemberRecord>> {
    let mut stmt = conn.prepare(
        "SELECT bundle_id, skill_uuid, skill_name FROM skill_bundle_member \
         WHERE bundle_id = ?1 ORDER BY skill_name",
    )?;
    let rows = stmt.query_map([bundle_id], row_to_member)?;
    rows.collect()
}

pub fn all_members(conn: &Connection) -> rusqlite::Result<Vec<SkillBundleMemberRecord>> {
    let mut stmt = conn.prepare(
        "SELECT bundle_id, skill_uuid, skill_name FROM skill_bundle_member \
         ORDER BY bundle_id, skill_name",
    )?;
    let rows = stmt.query_map([], row_to_member)?;
    rows.collect()
}

pub fn bundle_of_skill(conn: &Connection, skill_uuid: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT bundle_id FROM skill_bundle_member WHERE skill_uuid = ?1",
        [skill_uuid],
        |row| row.get(0),
    )
    .optional()
}

/// 把 Skill 归入合集；已属于别的合集时改归（行为 #3），原合集变空则删除。
/// 返回原合集 id（没有或就是本合集时为 `None`）。
pub fn assign_member(
    conn: &Connection,
    member: &SkillBundleMemberRecord,
) -> rusqlite::Result<Option<String>> {
    let previous = bundle_of_skill(conn, &member.skill_uuid)?;
    conn.execute(
        "DELETE FROM skill_bundle_member WHERE skill_uuid = ?1",
        [&member.skill_uuid],
    )?;
    conn.execute(
        "INSERT INTO skill_bundle_member (bundle_id, skill_uuid, skill_name) VALUES (?1, ?2, ?3)",
        params![member.bundle_id, member.skill_uuid, member.skill_name],
    )?;
    let moved_from = previous.filter(|id| *id != member.bundle_id);
    if let Some(old) = moved_from.as_deref() {
        delete_bundle_if_empty(conn, old)?;
    }
    Ok(moved_from)
}

/// 单独卸载成员（行为 #7）：移出合集，合集成员数归零时删除合集。返回所属合集 id。
pub fn remove_member(conn: &Connection, skill_uuid: &str) -> rusqlite::Result<Option<String>> {
    let bundle_id = bundle_of_skill(conn, skill_uuid)?;
    if let Some(id) = bundle_id.as_deref() {
        conn.execute(
            "DELETE FROM skill_bundle_member WHERE skill_uuid = ?1",
            [skill_uuid],
        )?;
        delete_bundle_if_empty(conn, id)?;
    }
    Ok(bundle_id)
}

/// 合集没有成员时删除合集行；返回是否删除。
pub fn delete_bundle_if_empty(conn: &Connection, bundle_id: &str) -> rusqlite::Result<bool> {
    let remaining: i64 = conn.query_row(
        "SELECT COUNT(*) FROM skill_bundle_member WHERE bundle_id = ?1",
        [bundle_id],
        |row| row.get(0),
    )?;
    if remaining > 0 {
        return Ok(false);
    }
    delete_bundle(conn, bundle_id)
}

#[cfg(test)]
#[path = "skill_bundle_tests.rs"]
mod tests;
