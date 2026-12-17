//! 角色库的读写。写入前统一走 `policy::normalize_role`。

use super::codes::*;
use super::constants::LIST_LIMIT;
use super::model::*;
use super::policy::normalize_role;
use super::store::{from_json, new_id, parse_capability, to_json};
use rusqlite::{params, Connection, OptionalExtension, Row};

const ROLE_COLUMNS: &str = "id, name, description, capability, model, tools_json, role_prompt,
     appearance_json, created_at, updated_at";

fn read_role(row: &Row<'_>) -> rusqlite::Result<TeamRoleRecord> {
    let capability: String = row.get(3)?;
    let tools: String = row.get(5)?;
    let appearance: String = row.get(7)?;
    Ok(TeamRoleRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        capability: parse_capability(&capability, 3)?,
        model: row.get(4)?,
        tools: from_json(&tools, 5)?,
        role_prompt: row.get(6)?,
        appearance: from_json(&appearance, 7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

pub fn list_roles(conn: &Connection) -> rusqlite::Result<Vec<TeamRoleRecord>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ROLE_COLUMNS} FROM team_role ORDER BY created_at, id LIMIT ?1"
    ))?;
    let rows = stmt.query_map([LIST_LIMIT], read_role)?;
    rows.collect()
}

pub fn get_role(conn: &Connection, id: &str) -> rusqlite::Result<Option<TeamRoleRecord>> {
    conn.query_row(
        &format!("SELECT {ROLE_COLUMNS} FROM team_role WHERE id = ?1"),
        [id],
        read_role,
    )
    .optional()
}

/// 引用这个角色（当负责人或成员）的团队名字。
fn teams_using(conn: &Connection, role_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name FROM team
         WHERE lead_role_id = ?1
            OR id IN (SELECT team_id FROM team_member WHERE role_id = ?1)
         ORDER BY created_at, id",
    )?;
    let rows = stmt.query_map([role_id], |row| row.get(0))?;
    rows.collect()
}

/// 新建或修改角色。档位只属于角色，改了对所有用到它的团队生效。
pub fn save_role(
    conn: &Connection,
    input: TeamRoleInput,
    now: i64,
) -> Result<TeamRoleRecord, TeamError> {
    let role = normalize_role(input)?;
    let (id, created_at) = match &role.id {
        Some(id) => {
            let existing = get_role(conn, id)?
                .ok_or_else(|| TeamError::new(TEAM_ROLE_NOT_FOUND, "角色不存在"))?;
            (id.clone(), existing.created_at)
        }
        None => (new_id(), now),
    };
    conn.execute(
        "INSERT INTO team_role (id, name, description, capability, model, tools_json,
             role_prompt, appearance_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             capability = excluded.capability,
             model = excluded.model,
             tools_json = excluded.tools_json,
             role_prompt = excluded.role_prompt,
             appearance_json = excluded.appearance_json,
             updated_at = excluded.updated_at",
        params![
            id,
            role.name,
            role.description,
            role.capability.as_str(),
            role.model,
            to_json(&role.tools)?,
            role.role_prompt,
            to_json(&role.appearance)?,
            created_at,
            now,
        ],
    )?;
    get_role(conn, &id)?.ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "角色写入后读不到"))
}

/// 删角色。还有团队在用时不删，返回这些团队的名字。
pub fn delete_role(conn: &Connection, id: &str) -> Result<TeamRoleDeleteOutcome, TeamError> {
    let blocking_teams = teams_using(conn, id)?;
    if !blocking_teams.is_empty() {
        return Ok(TeamRoleDeleteOutcome {
            deleted: false,
            blocking_teams,
        });
    }
    let changed = conn.execute("DELETE FROM team_role WHERE id = ?1", [id])?;
    Ok(TeamRoleDeleteOutcome {
        deleted: changed > 0,
        blocking_teams,
    })
}
