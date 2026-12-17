//! Skill / 合集与 CLI / MCP 的关联（v64 起，表 `skill_ability_link`，随 `skill_bundle` 同一迁移建表）。
//!
//! 目标按名弱引用（不做外键）：CLI 或 MCP 被删时不连带删关联，只在反查时显示「未安装」。
//! owner 被卸载（单个 Skill / 合集）时由卸载事务调用 [`delete_links_for_owner`] 清掉。

use rusqlite::{params, Connection};

pub const TABLE_SKILL_ABILITY_LINK: &str = "skill_ability_link";
pub const SKILL_ABILITY_LINK_COLUMNS: &[&str] = &[
    "owner_kind",
    "owner_id",
    "target_kind",
    "target_ref",
    "origin",
    "created_at",
];
pub const INDEX_SKILL_ABILITY_LINK_TARGET: &str = "idx_skill_ability_link_target";

/// owner_kind：单个 Skill（owner_id = skill_uuid）/ 合集（owner_id = bundle_id）。
pub const OWNER_KIND_SKILL: &str = "skill";
pub const OWNER_KIND_BUNDLE: &str = "bundle";
/// target_kind：CLI 登记名 / MCP 服务器名。新增类型只加常量。
pub const TARGET_KIND_CLI: &str = "cli";
pub const TARGET_KIND_MCP: &str = "mcp";
/// 哨兵：已判定过、没有任何携带关系（含企业下行跳过判定）。让每个 Skill 只判定一次；
/// carrier 派生与按目标反查都忽略它。`target_ref` 固定为 [`NONE_TARGET_REF`]。
pub const TARGET_KIND_NONE: &str = "none";
pub const NONE_TARGET_REF: &str = "";
/// origin：来自 SKILL.md 元数据的自动判定 / 用户手动关联（自动补写永不覆盖 manual）。
pub const ORIGIN_DECLARED: &str = "declared";
/// 手动关联入口本期不做（契约「不做」），目前只在测试里构造 manual 行验证不被覆盖。
#[cfg(test)]
pub const ORIGIN_MANUAL: &str = "manual";

pub(super) const CREATE_SKILL_ABILITY_LINK: &str = r"
CREATE TABLE IF NOT EXISTS skill_ability_link (
    owner_kind  TEXT NOT NULL,
    owner_id    TEXT NOT NULL,
    target_kind TEXT NOT NULL,
    target_ref  TEXT NOT NULL,
    origin      TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (owner_kind, owner_id, target_kind, target_ref)
);
CREATE INDEX IF NOT EXISTS idx_skill_ability_link_target
    ON skill_ability_link(target_kind, target_ref);
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillAbilityLink {
    pub owner_kind: String,
    pub owner_id: String,
    pub target_kind: String,
    pub target_ref: String,
    pub origin: String,
    pub created_at: i64,
}

const LINK_SELECT: &str = "SELECT owner_kind, owner_id, target_kind, target_ref, origin, \
     created_at FROM skill_ability_link";

fn row_to_link(row: &rusqlite::Row<'_>) -> rusqlite::Result<SkillAbilityLink> {
    Ok(SkillAbilityLink {
        owner_kind: row.get(0)?,
        owner_id: row.get(1)?,
        target_kind: row.get(2)?,
        target_ref: row.get(3)?,
        origin: row.get(4)?,
        created_at: row.get(5)?,
    })
}

/// 插入一条关联；主键已存在时保持原行（不把 manual 降级成 declared）。返回是否新插入。
pub fn insert_link(conn: &Connection, link: &SkillAbilityLink) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "INSERT OR IGNORE INTO skill_ability_link \
         (owner_kind, owner_id, target_kind, target_ref, origin, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            link.owner_kind,
            link.owner_id,
            link.target_kind,
            link.target_ref,
            link.origin,
            link.created_at
        ],
    )?;
    Ok(changed > 0)
}

/// 删除单条关联；返回是否删到。手动关联界面本期不做，目前只有测试调用。
#[cfg(test)]
pub fn delete_link(
    conn: &Connection,
    owner_kind: &str,
    owner_id: &str,
    target_kind: &str,
    target_ref: &str,
) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "DELETE FROM skill_ability_link WHERE owner_kind = ?1 AND owner_id = ?2 \
         AND target_kind = ?3 AND target_ref = ?4",
        params![owner_kind, owner_id, target_kind, target_ref],
    )?;
    Ok(changed > 0)
}

/// owner 被卸载时删除它的全部关联；返回删除行数。
pub fn delete_links_for_owner(
    conn: &Connection,
    owner_kind: &str,
    owner_id: &str,
) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM skill_ability_link WHERE owner_kind = ?1 AND owner_id = ?2",
        params![owner_kind, owner_id],
    )
}

/// 只删 origin=declared 的关联（重新判定前清旧值，manual 保留）。
pub fn delete_declared_links_for_owner(
    conn: &Connection,
    owner_kind: &str,
    owner_id: &str,
) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM skill_ability_link WHERE owner_kind = ?1 AND owner_id = ?2 AND origin = ?3",
        params![owner_kind, owner_id, ORIGIN_DECLARED],
    )
}

/// 目前只有测试调用（生产读取走 [`links_for_owner_kind`] 一次读出）。
#[cfg(test)]
pub fn links_for_owner(
    conn: &Connection,
    owner_kind: &str,
    owner_id: &str,
) -> rusqlite::Result<Vec<SkillAbilityLink>> {
    let mut stmt = conn.prepare(&format!(
        "{LINK_SELECT} WHERE owner_kind = ?1 AND owner_id = ?2 ORDER BY target_kind, target_ref"
    ))?;
    let rows = stmt.query_map(params![owner_kind, owner_id], row_to_link)?;
    rows.collect()
}

/// 按目标反查（走 `idx_skill_ability_link_target`），供 CLI / MCP 卡片统计「附带 N 个 Skill」。
/// 哨兵 [`TARGET_KIND_NONE`] 不是真实目标，查它恒返回空。卡片反查本期不做，目前只有测试调用。
#[cfg(test)]
pub fn links_for_target(
    conn: &Connection,
    target_kind: &str,
    target_ref: &str,
) -> rusqlite::Result<Vec<SkillAbilityLink>> {
    if target_kind == TARGET_KIND_NONE {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(&format!(
        "{LINK_SELECT} WHERE target_kind = ?1 AND target_ref = ?2 ORDER BY owner_kind, owner_id"
    ))?;
    let rows = stmt.query_map(params![target_kind, target_ref], row_to_link)?;
    rows.collect()
}

/// 某一 owner_kind 下全部关联（列表派生 `carrier` 时一次读出，避免逐行查询）。
pub fn links_for_owner_kind(
    conn: &Connection,
    owner_kind: &str,
) -> rusqlite::Result<Vec<SkillAbilityLink>> {
    let mut stmt = conn.prepare(&format!("{LINK_SELECT} WHERE owner_kind = ?1"))?;
    let rows = stmt.query_map([owner_kind], row_to_link)?;
    rows.collect()
}

/// 已有任意关联（declared 或 manual）的 owner id 集合；补写时据此跳过，保证幂等。
pub fn owners_with_links(
    conn: &Connection,
    owner_kind: &str,
) -> rusqlite::Result<std::collections::HashSet<String>> {
    let mut stmt =
        conn.prepare("SELECT DISTINCT owner_id FROM skill_ability_link WHERE owner_kind = ?1")?;
    let rows = stmt.query_map([owner_kind], |row| row.get::<_, String>(0))?;
    rows.collect()
}

#[cfg(test)]
#[path = "skill_ability_link_tests.rs"]
mod tests;
