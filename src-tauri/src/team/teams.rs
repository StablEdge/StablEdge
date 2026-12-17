//! 团队定义的读写。结构校验走 `policy::normalize_team`，引用的角色要在库里。
//! 能力档位只看角色自己，团队不设上限。

use super::codes::*;
use super::constants::LIST_LIMIT;
use super::model::*;
use super::policy::normalize_team;
use super::roles::get_role;
use super::store::new_id;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::collections::HashMap;

const TEAM_COLUMNS: &str =
    "id, name, description, lead_role_id, budget_tokens, allow_recruit, created_at, updated_at";

fn read_team(row: &Row<'_>) -> rusqlite::Result<TeamRecord> {
    Ok(TeamRecord {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        lead_role_id: row.get(3)?,
        member_role_ids: Vec::new(),
        limits: TeamLimits {
            budget_tokens: row.get(4)?,
        },
        allow_recruit: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn members_of(conn: &Connection, team_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT role_id FROM team_member WHERE team_id = ?1 ORDER BY position")?;
    let rows = stmt.query_map([team_id], |row| row.get(0))?;
    rows.collect()
}

pub fn list_teams(conn: &Connection) -> rusqlite::Result<Vec<TeamRecord>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {TEAM_COLUMNS} FROM team ORDER BY created_at, id LIMIT ?1"
    ))?;
    let mut teams: Vec<TeamRecord> = stmt
        .query_map([LIST_LIMIT], read_team)?
        .collect::<rusqlite::Result<_>>()?;
    let mut members: HashMap<String, Vec<String>> = HashMap::new();
    let mut stmt =
        conn.prepare("SELECT team_id, role_id FROM team_member ORDER BY team_id, position")?;
    for row in stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get(1)?)))? {
        let (team_id, role_id) = row?;
        members.entry(team_id).or_default().push(role_id);
    }
    for team in &mut teams {
        team.member_role_ids = members.remove(&team.id).unwrap_or_default();
    }
    Ok(teams)
}

pub fn get_team(conn: &Connection, id: &str) -> rusqlite::Result<Option<TeamRecord>> {
    let team = conn
        .query_row(
            &format!("SELECT {TEAM_COLUMNS} FROM team WHERE id = ?1"),
            [id],
            read_team,
        )
        .optional()?;
    team.map(|mut team| {
        team.member_role_ids = members_of(conn, &team.id)?;
        Ok(team)
    })
    .transpose()
}

/// 负责人与成员都要在角色库里。
fn check_roles(conn: &Connection, team: &TeamInput) -> Result<(), TeamError> {
    let people = std::iter::once(&team.lead_role_id).chain(&team.member_role_ids);
    for role_id in people {
        if get_role(conn, role_id)?.is_none() {
            return Err(TeamError::new(
                TEAM_ROLE_NOT_FOUND,
                format!("角色 {role_id} 不在角色库里"),
            ));
        }
    }
    Ok(())
}

/// 新建或修改团队。成员整体替换，顺序即工位顺序。
pub fn save_team(
    conn: &mut Connection,
    input: TeamInput,
    now: i64,
) -> Result<TeamRecord, TeamError> {
    let team = normalize_team(input)?;
    check_roles(conn, &team)?;
    let (id, created_at) = match &team.id {
        Some(id) => {
            let existing =
                get_team(conn, id)?.ok_or_else(|| TeamError::new(TEAM_NOT_FOUND, "团队不存在"))?;
            (id.clone(), existing.created_at)
        }
        None => (new_id(), now),
    };
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO team (id, name, description, lead_role_id, budget_tokens,
             allow_recruit, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             lead_role_id = excluded.lead_role_id,
             budget_tokens = excluded.budget_tokens,
             allow_recruit = excluded.allow_recruit,
             updated_at = excluded.updated_at",
        params![
            id,
            team.name,
            team.description,
            team.lead_role_id,
            team.limits.budget_tokens,
            team.allow_recruit,
            created_at,
            now,
        ],
    )?;
    tx.execute("DELETE FROM team_member WHERE team_id = ?1", [&id])?;
    for (position, role_id) in team.member_role_ids.iter().enumerate() {
        tx.execute(
            "INSERT INTO team_member (team_id, role_id, position) VALUES (?1, ?2, ?3)",
            params![id, role_id, position as i64],
        )?;
    }
    tx.commit()?;
    get_team(conn, &id)?.ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "团队写入后读不到"))
}

/// 删除团队。还有办公室对话属于它时不删，先删对话。
pub fn delete_team(conn: &Connection, id: &str) -> Result<bool, TeamError> {
    if super::conversations::count_of_team(conn, id)? > 0 {
        return Err(TeamError::new(
            TEAM_HAS_CONVERSATIONS,
            "这个团队还有办公室对话，先删掉这些对话",
        ));
    }
    Ok(conn.execute("DELETE FROM team WHERE id = ?1", [id])? > 0)
}
