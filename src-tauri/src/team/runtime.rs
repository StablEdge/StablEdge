//! 办公室对话每一轮交给 Sidecar 的团队快照。
//!
//! 角色正文、模型与工具都由宿主按 thread 的绑定从 `team.db` 读出，前端只说明“这是团队轮次”
//! 和“直接派给谁”，伪造不了提示词或放宽工具。每轮解析时顺带记下负责人已知的换项目次数，
//! 并把上一轮遗留的执行中卡片记为中断。

use super::codes::*;
use super::conversations::get_conversation;
use super::model::{TeamCapability, TeamRecord, TeamRoleRecord};
use super::policy::allowed_tools;
use super::roles::get_role;
use super::store::now_ms;
use super::tasks::interrupt_running;
use super::teams::get_team;
use super::workspace_changes::take_lead_notice;
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TeamRoleSnapshot {
    pub id: String,
    pub name: String,
    pub description: String,
    pub capability: TeamCapability,
    /// `None` 表示跟随模型槽位。
    pub model: Option<String>,
    pub tools: Vec<String>,
    pub role_prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TeamTurnContext {
    pub team_id: String,
    pub team_name: String,
    pub budget_tokens: i64,
    pub lead: TeamRoleSnapshot,
    /// 按工位顺序。
    pub members: Vec<TeamRoleSnapshot>,
    /// 用户 @ 了成员时，这一轮直接交给他们，按 @ 的先后。
    pub direct_member_ids: Vec<String>,
    /// 这间办公室换过几次项目；成员按它比对自己上次见到的项目。
    pub workspace_epoch: i64,
    /// 上一轮之后换过项目，负责人这一轮要知道之前的文件结果不再作依据。
    pub workspace_changed: bool,
}

/// 工具按档位再收窄一次：档位允许的集合以后变小时，旧角色不会带着多出的工具上场。
fn snapshot(role: TeamRoleRecord) -> TeamRoleSnapshot {
    let allowed: HashSet<&str> = allowed_tools(role.capability).collect();
    let tools = role
        .tools
        .into_iter()
        .filter(|tool| allowed.contains(tool.as_str()))
        .collect();
    TeamRoleSnapshot {
        id: role.id,
        name: role.name,
        description: role.description,
        capability: role.capability,
        model: role.model,
        tools,
        role_prompt: role.role_prompt,
    }
}

fn load_role(conn: &Connection, role_id: &str) -> Result<TeamRoleSnapshot, TeamError> {
    let role = get_role(conn, role_id)?.ok_or_else(|| {
        TeamError::new(TEAM_ROLE_NOT_FOUND, format!("角色 {role_id} 不在角色库里"))
    })?;
    Ok(snapshot(role))
}

/// 绑定、团队、直接派活的成员三项查验，回团队与去重后的成员 id；不读角色、不记任何东西。
fn direct_members(
    conn: &Connection,
    thread_id: &str,
    direct_member_ids: &[String],
) -> Result<(TeamRecord, Vec<String>), TeamError> {
    let binding = get_conversation(conn, thread_id)?
        .ok_or_else(|| TeamError::new(TEAM_CONVERSATION_NOT_FOUND, "这条对话不属于任何团队"))?;
    let team = get_team(conn, &binding.team_id)?
        .ok_or_else(|| TeamError::new(TEAM_NOT_FOUND, "团队不存在"))?;
    let mut direct = Vec::<String>::new();
    for id in direct_member_ids.iter().map(|id| id.trim()) {
        if id.is_empty() || direct.iter().any(|seen| seen == id) {
            continue;
        }
        if !team.member_role_ids.iter().any(|member| member == id) {
            return Err(TeamError::new(
                TEAM_MEMBER_NOT_FOUND,
                "要派活的成员不在这个团队里",
            ));
        }
        direct.push(id.to_owned());
    }
    Ok((team, direct))
}

/// 发送前的同步预校验（终端 `turn.send`）：只做 [`resolve_turn`] 的前三项查验，
/// 不记换项目通知、不中断卡片——那两件有副作用，留给这一轮真正解析时做。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn check_turn(
    conn: &Connection,
    thread_id: &str,
    direct_member_ids: &[String],
) -> Result<(), TeamError> {
    direct_members(conn, thread_id, direct_member_ids).map(|_| ())
}

pub fn resolve_turn(
    conn: &Connection,
    thread_id: &str,
    direct_member_ids: &[String],
) -> Result<TeamTurnContext, TeamError> {
    let (team, direct) = direct_members(conn, thread_id, direct_member_ids)?;
    let members = team
        .member_role_ids
        .iter()
        .map(|id| load_role(conn, id))
        .collect::<Result<_, _>>()?;
    let (workspace_epoch, workspace_changed) = take_lead_notice(conn, thread_id)?;
    // 新的一轮开始时，上一轮还记着执行中的卡片已经没人在做了（应用重启、sidecar 退出）。
    interrupt_running(conn, thread_id, now_ms())?;
    Ok(TeamTurnContext {
        workspace_epoch,
        workspace_changed,
        lead: load_role(conn, &team.lead_role_id)?,
        members,
        team_id: team.id,
        team_name: team.name,
        budget_tokens: team.limits.budget_tokens,
        direct_member_ids: direct,
    })
}
