//! 功力包（Power Pack）的表结构：`power_pack` 一包一行，`power_pack_member` 是包里的成员清单。
//!
//! 包只是「点名清单」：成员按 `member_kind` + `member_ref` 指向本机已有的能力（Skill、Skill 合集、
//! MCP 服务 / 工具、插件、CLI、云端知识库文件夹），不复制能力本身，也不在这里装任何东西。
//! 读写在 [`super::power_pack`]。不加外键：删包时在同一事务里删成员行。
//! v67 归插件发起 Agent 审计表，本迁移占 v68（v67 → v68），只建新表、不动旧表。

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::migration::write_schema_version;

/// 本表迁移写入的 user.db 版本号（v67 归 `plugin_agent_run`）。
pub const SCHEMA_VERSION_POWER_PACK: u32 = 68;

pub const TABLE_POWER_PACK: &str = "power_pack";
pub const TABLE_POWER_PACK_MEMBER: &str = "power_pack_member";
/// 与 `CREATE_POWER_PACK` 同步维护；开库校验与读写共用这份列序。
pub const POWER_PACK_COLUMNS: &[&str] = &[
    "pack_id",
    "name",
    "icon",
    "description",
    "version",
    "source",
    "source_ref",
    "is_private",
    "pinned",
    "created_at",
    "updated_at",
];
pub const POWER_PACK_MEMBER_COLUMNS: &[&str] = &[
    "pack_id",
    "member_kind",
    "member_ref",
    "title",
    "install_hint",
    "position",
];
/// 按包读成员（`WHERE pack_id = ? ORDER BY position`）走的索引。
pub const IDX_POWER_PACK_MEMBER_PACK: &str = "idx_power_pack_member_pack";

pub(super) const POWER_PACK_TABLE_CONTRACTS: &[(&str, &[&str])] = &[
    (TABLE_POWER_PACK, POWER_PACK_COLUMNS),
    (TABLE_POWER_PACK_MEMBER, POWER_PACK_MEMBER_COLUMNS),
];
pub(super) const POWER_PACK_INDEX_CONTRACTS: &[&str] = &[IDX_POWER_PACK_MEMBER_PACK];

/// 时间是 UTC 毫秒；`source` 是 user / imported；`version` 每次保存加一；
/// `is_private` 是给 0.4.6 私有包预留的列：0.4.5 不读不写、恒为 0，到时不用再升 schema。
/// `install_hint` 存导入时对方给的来源提示（JSON，可空），本机缺这项能力时界面据此提示去哪装。
const CREATE_POWER_PACK: &str = r"
CREATE TABLE IF NOT EXISTS power_pack (
    pack_id     TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    icon        TEXT,
    description TEXT NOT NULL DEFAULT '',
    version     INTEGER NOT NULL DEFAULT 1,
    source      TEXT NOT NULL,
    source_ref  TEXT,
    is_private  INTEGER NOT NULL DEFAULT 0,
    pinned      INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS power_pack_member (
    pack_id      TEXT NOT NULL,
    member_kind  TEXT NOT NULL,
    member_ref   TEXT NOT NULL,
    title        TEXT NOT NULL DEFAULT '',
    install_hint TEXT,
    position     INTEGER NOT NULL,
    PRIMARY KEY (pack_id, member_kind, member_ref)
);
CREATE INDEX IF NOT EXISTS idx_power_pack_member_pack
    ON power_pack_member(pack_id, position);
";

/// 建表与索引；`IF NOT EXISTS` 保证重复执行不报错、不动已有数据。事务由调用方（迁移）开。
pub(super) fn create_tables(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(CREATE_POWER_PACK)
}

/// v67 → v68：建表与索引、写版本号在一个 IMMEDIATE 事务里；只做加法，重复执行不动已有行。
pub(super) fn migrate_v67_to_v68(conn: &Connection) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    create_tables(&tx)?;
    write_schema_version(&tx, SCHEMA_VERSION_POWER_PACK)?;
    tx.commit()
}

/// 开库校验：两张表的列与索引，缺任何一项 fail-fast（与主契约同口径）。
pub(super) fn verify_schema(conn: &Connection) -> rusqlite::Result<()> {
    super::schema_contract_verify::verify_contracts(
        conn,
        POWER_PACK_TABLE_CONTRACTS,
        POWER_PACK_INDEX_CONTRACTS,
    )
}

#[cfg(test)]
#[path = "power_pack_schema_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "power_pack_version_tests.rs"]
mod version_tests;
