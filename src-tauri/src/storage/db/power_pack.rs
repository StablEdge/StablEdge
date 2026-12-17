//! 功力包的读写（表结构见 [`super::power_pack_schema`]）。
//!
//! 这里只管行与结构体的互转和事务边界；名字查重、成员上限、版本号递增等规则在
//! `commands::power_pack::rules`。一次保存整包覆盖：包头 upsert、成员先删后插，在一个
//! IMMEDIATE 事务里完成，读的一方不会看到半包。

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::power_pack_schema::{POWER_PACK_COLUMNS, TABLE_POWER_PACK, TABLE_POWER_PACK_MEMBER};

/// `power_pack.source`：用户自己建的 / 从别人那里导入的。
pub const PACK_SOURCE_USER: &str = "user";
pub const PACK_SOURCE_IMPORTED: &str = "imported";

/// 包里的一项成员：`kind` 取值见 `commands::power_pack::rules::MEMBER_KINDS`，
/// `target` 是该种类的身份（Skill 名、合集 id、MCP 服务名、`mcp__服务__工具`、插件 id、CLI 名、
/// 云端知识库文件夹 UUID），`title` 只用于展示。
#[derive(Debug, Clone, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PowerPackMember {
    pub kind: String,
    pub target: String,
    #[serde(default)]
    pub title: String,
    /// 导入时对方附带的来源提示（JSON 文本）；本机缺这项能力时界面据此提示去哪装。
    #[serde(default)]
    pub install_hint: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PowerPack {
    pub pack_id: String,
    pub name: String,
    pub icon: Option<String>,
    pub description: String,
    /// 每次保存加一；导出文件与发送时的 `explicit_packs` 都带上，便于对照。
    pub version: i64,
    /// [`PACK_SOURCE_USER`] / [`PACK_SOURCE_IMPORTED`]。
    pub source: String,
    /// 导入来源说明（如原作者写的包 id），自己建的包为空。
    pub source_ref: Option<String>,
    /// 0.4.6 私有包预留；0.4.5 恒为 false，前端不读。
    pub is_private: bool,
    pub pinned: bool,
    /// UTC 毫秒。
    pub created_at: i64,
    pub updated_at: i64,
    pub members: Vec<PowerPackMember>,
}

const MEMBER_SELECT: &str = "SELECT member_kind, member_ref, title, install_hint \
     FROM power_pack_member WHERE pack_id = ?1 ORDER BY position";

fn pack_select() -> String {
    format!(
        "SELECT {} FROM {TABLE_POWER_PACK}",
        POWER_PACK_COLUMNS.join(", ")
    )
}

fn row_to_pack(row: &rusqlite::Row<'_>) -> rusqlite::Result<PowerPack> {
    Ok(PowerPack {
        pack_id: row.get(0)?,
        name: row.get(1)?,
        icon: row.get(2)?,
        description: row.get(3)?,
        version: row.get(4)?,
        source: row.get(5)?,
        source_ref: row.get(6)?,
        is_private: row.get(7)?,
        pinned: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        members: Vec::new(),
    })
}

fn row_to_member(row: &rusqlite::Row<'_>) -> rusqlite::Result<PowerPackMember> {
    Ok(PowerPackMember {
        kind: row.get(0)?,
        target: row.get(1)?,
        title: row.get(2)?,
        install_hint: row.get(3)?,
    })
}

fn members_of(conn: &Connection, pack_id: &str) -> rusqlite::Result<Vec<PowerPackMember>> {
    let mut stmt = conn.prepare(MEMBER_SELECT)?;
    let rows = stmt.query_map([pack_id], row_to_member)?;
    rows.collect()
}

fn with_members(conn: &Connection, mut pack: PowerPack) -> rusqlite::Result<PowerPack> {
    pack.members = members_of(conn, &pack.pack_id)?;
    Ok(pack)
}

/// 置顶的在前，其余按最近修改、名字排序，保证列表稳定。
pub fn list_packs(conn: &Connection) -> rusqlite::Result<Vec<PowerPack>> {
    let sql = format!(
        "{} ORDER BY pinned DESC, updated_at DESC, name",
        pack_select()
    );
    let mut stmt = conn.prepare(&sql)?;
    let packs = stmt
        .query_map([], row_to_pack)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    packs
        .into_iter()
        .map(|pack| with_members(conn, pack))
        .collect()
}

pub fn get_pack(conn: &Connection, pack_id: &str) -> rusqlite::Result<Option<PowerPack>> {
    let sql = format!("{} WHERE pack_id = ?1", pack_select());
    let pack = conn.query_row(&sql, [pack_id], row_to_pack).optional()?;
    pack.map(|pack| with_members(conn, pack)).transpose()
}

/// 同名（去掉首尾空白、不区分 ASCII 大小写）的另一个包的 id；`except` 是正在保存的包自己。
pub fn pack_id_named(
    conn: &Connection,
    name: &str,
    except: Option<&str>,
) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT pack_id FROM power_pack WHERE lower(trim(name)) = lower(trim(?1)) \
         AND pack_id IS NOT ?2 LIMIT 1",
        params![name, except],
        |row| row.get(0),
    )
    .optional()
}

/// 整包覆盖写入：包头 upsert，成员先删后按顺序插入，一个事务。
pub fn save_pack(conn: &Connection, pack: &PowerPack) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute(
        "INSERT INTO power_pack (pack_id, name, icon, description, version, source, source_ref, \
         is_private, pinned, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
         ON CONFLICT(pack_id) DO UPDATE SET name = excluded.name, icon = excluded.icon, \
         description = excluded.description, version = excluded.version, \
         source = excluded.source, source_ref = excluded.source_ref, \
         is_private = excluded.is_private, pinned = excluded.pinned, \
         updated_at = excluded.updated_at",
        params![
            pack.pack_id,
            pack.name,
            pack.icon,
            pack.description,
            pack.version,
            pack.source,
            pack.source_ref,
            pack.is_private,
            pack.pinned,
            pack.created_at,
            pack.updated_at
        ],
    )?;
    tx.execute(
        &format!("DELETE FROM {TABLE_POWER_PACK_MEMBER} WHERE pack_id = ?1"),
        [&pack.pack_id],
    )?;
    for (position, member) in pack.members.iter().enumerate() {
        tx.execute(
            "INSERT INTO power_pack_member \
             (pack_id, member_kind, member_ref, title, install_hint, position) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                pack.pack_id,
                member.kind,
                member.target,
                member.title,
                member.install_hint,
                i64::try_from(position).unwrap_or(i64::MAX)
            ],
        )?;
    }
    tx.commit()
}

/// 只改置顶，不动版本号与修改时间（置顶是本机的摆放偏好，不算改包）。返回是否改到。
pub fn set_pinned(conn: &Connection, pack_id: &str, pinned: bool) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE power_pack SET pinned = ?2 WHERE pack_id = ?1",
        params![pack_id, pinned],
    )?;
    Ok(changed > 0)
}

/// 删包与全部成员行，一个事务；返回是否删到包行。只删清单，不卸载任何能力。
pub fn delete_pack(conn: &Connection, pack_id: &str) -> rusqlite::Result<bool> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute(
        &format!("DELETE FROM {TABLE_POWER_PACK_MEMBER} WHERE pack_id = ?1"),
        [pack_id],
    )?;
    let changed = tx.execute(
        &format!("DELETE FROM {TABLE_POWER_PACK} WHERE pack_id = ?1"),
        [pack_id],
    )?;
    tx.commit()?;
    Ok(changed > 0)
}

#[cfg(test)]
#[path = "power_pack_tests.rs"]
mod tests;
