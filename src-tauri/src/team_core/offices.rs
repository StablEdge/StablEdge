//! 办公室：列表、读一间、新建、删除、发送前的成员预校验、负责人模型。
//!
//! 办公室是一条隐藏 thread（`user.db`，`is_hidden=1`）加一条团队绑定（`team.db`）。新建与删除的
//! 顺序同图形版 `officeStore.ts`：先建隐藏 thread 再绑，绑定失败删掉刚建的 thread；删除先删 thread 再解绑，两步都可重做（不连带子代理线程，Q-286-6）。

use std::collections::HashMap;

use rusqlite::Connection;
use serde::Serialize;

use super::{is_busy, with_store, OFFICE_THREAD_PREFIX};
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::storage::{get_thread, thread_manage, thread_running};
use crate::state::AppState;
use crate::storage::db::open_user_db;
use crate::team::codes::{
    TeamError, TEAM_CONVERSATION_BUSY, TEAM_CONVERSATION_NOT_FOUND, TEAM_NOT_FOUND,
    TEAM_STORE_FAILED,
};
use crate::team::model::{TeamConversationInfo, TeamRecord};
use crate::team::{conversations, roles, runtime, store, teams};

/// 办公室里的一个人（负责人或成员）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct OfficePerson {
    pub role_id: String,
    /// 角色已从库里删掉时为角色 id。
    pub name: String,
    /// 角色配的模型；跟随模型槽位时没有。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_key: Option<String>,
}

/// 一间办公室（终端桥 `team.offices.*` 的应答形状，字段 snake_case 同桥的惯例）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct OfficeView {
    pub thread_id: String,
    pub title: String,
    pub team_id: String,
    pub team_name: String,
    pub workspace_uuid: Option<String>,
    pub lead: OfficePerson,
    /// 按工位顺序。
    pub members: Vec<OfficePerson>,
    /// 这一轮还在跑。
    pub busy: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 团队与它的人（读一次 `team.db`）。
#[derive(Debug, Clone)]
struct OfficeTeam {
    name: String,
    lead: OfficePerson,
    members: Vec<OfficePerson>,
}

/// 新建办公室的参数。
#[derive(Debug, Clone)]
pub(crate) struct CreateOffice {
    pub team_id: String,
    pub workspace_uuid: Option<String>,
    /// 不给时用团队名。
    pub title: Option<String>,
}

fn store_failed(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::retryable(TEAM_STORE_FAILED, error.to_string())
}

fn person(conn: &Connection, role_id: &str) -> Result<OfficePerson, TeamError> {
    let role = roles::get_role(conn, role_id)?;
    Ok(OfficePerson {
        role_id: role_id.to_owned(),
        name: role
            .as_ref()
            .map_or_else(|| role_id.to_owned(), |r| r.name.clone()),
        model_key: role.and_then(|r| r.model),
    })
}

fn office_team(conn: &Connection, team: &TeamRecord) -> Result<OfficeTeam, TeamError> {
    Ok(OfficeTeam {
        name: team.name.clone(),
        lead: person(conn, &team.lead_role_id)?,
        members: team
            .member_role_ids
            .iter()
            .map(|id| person(conn, id))
            .collect::<Result<_, _>>()?,
    })
}

fn view(info: TeamConversationInfo, team: &OfficeTeam, busy: bool) -> OfficeView {
    OfficeView {
        thread_id: info.thread_id,
        title: info.title,
        team_id: info.team_id,
        team_name: team.name.clone(),
        workspace_uuid: info.workspace_uuid,
        lead: team.lead.clone(),
        members: team.members.clone(),
        busy,
        created_at: info.created_at,
        updated_at: info.updated_at,
    }
}

/// 所有办公室对话，新对话最先；对应 thread 已不在的绑定不列出（图形版 `team_conversation_list`）。
pub(crate) async fn conversation_list(
    state: &AppState,
) -> CommandResult<Vec<TeamConversationInfo>> {
    let user_root = state.user_root();
    let bindings = with_store(user_root.clone(), |conn| {
        Ok(conversations::list_conversations(conn)?)
    })
    .await?;
    tokio::task::spawn_blocking(move || {
        let conn = open_user_db(&user_root).map_err(store_failed)?;
        let mut listed = Vec::with_capacity(bindings.len());
        for binding in bindings {
            let Some(thread) = get_thread(&conn, &binding.thread_id).map_err(store_failed)? else {
                continue;
            };
            listed.push(TeamConversationInfo {
                thread_id: binding.thread_id,
                team_id: binding.team_id,
                created_at: binding.created_at,
                title: thread.title,
                updated_at: thread.updated_at,
                workspace_uuid: thread.workspace_uuid,
            });
        }
        Ok(listed)
    })
    .await
    .map_err(store_failed)?
}

/// 办公室列表；`workspace` 给了只列这个项目的。团队已不在的绑定不列出。
pub(crate) async fn list_offices(
    state: &AppState,
    workspace: Option<&str>,
) -> CommandResult<Vec<OfficeView>> {
    let listed: Vec<TeamConversationInfo> = conversation_list(state)
        .await?
        .into_iter()
        .filter(|info| workspace.is_none() || info.workspace_uuid.as_deref() == workspace)
        .collect();
    let mut team_ids: Vec<String> = listed.iter().map(|info| info.team_id.clone()).collect();
    team_ids.dedup();
    let teams = with_store(state.user_root(), move |conn| {
        let mut found = HashMap::new();
        for id in team_ids {
            if let Some(team) = teams::get_team(conn, &id)? {
                found.insert(id, office_team(conn, &team)?);
            }
        }
        Ok(found)
    })
    .await?;
    let ids: Vec<String> = listed.iter().map(|info| info.thread_id.clone()).collect();
    let running = thread_running::running_threads(state, &ids).await;
    Ok(listed
        .into_iter()
        .filter_map(|info| {
            let team = teams.get(&info.team_id)?;
            let busy = running.contains(&info.thread_id);
            Some(view(info, team, busy))
        })
        .collect())
}

/// 这条对话绑的团队 id；不是办公室为 `None`。
pub(crate) async fn office_team_id(
    state: &AppState,
    thread_id: &str,
) -> CommandResult<Option<String>> {
    let id = thread_id.to_owned();
    with_store(state.user_root(), move |conn| {
        Ok(conversations::get_conversation(conn, &id)?.map(|binding| binding.team_id))
    })
    .await
}

/// 读一间办公室；不是办公室（没绑定，或 thread 已不在）为 `None`。
pub(crate) async fn get_office(
    state: &AppState,
    thread_id: &str,
) -> CommandResult<Option<OfficeView>> {
    let id = thread_id.to_owned();
    let found = with_store(state.user_root(), move |conn| {
        let Some(binding) = conversations::get_conversation(conn, &id)? else {
            return Ok(None);
        };
        let team = teams::get_team(conn, &binding.team_id)?
            .ok_or_else(|| TeamError::new(TEAM_NOT_FOUND, "团队不存在"))?;
        Ok(Some((binding, office_team(conn, &team)?)))
    })
    .await?;
    let Some((binding, team)) = found else {
        return Ok(None);
    };
    let Some(thread) = thread_manage::thread_info(state, thread_id).await? else {
        return Ok(None);
    };
    let info = TeamConversationInfo {
        thread_id: binding.thread_id,
        team_id: binding.team_id,
        created_at: binding.created_at,
        title: thread.title,
        updated_at: thread.updated_at,
        workspace_uuid: thread.workspace_uuid,
    };
    Ok(Some(view(info, &team, is_busy(state, thread_id).await)))
}

fn new_office_id() -> String {
    format!("{OFFICE_THREAD_PREFIX}-{}", uuid::Uuid::new_v4().simple())
}

/// 新建办公室（调用方已持作用域读锁）：先查团队，再建隐藏 thread、绑定；绑定失败删掉刚建的 thread。
pub(crate) async fn create_office(
    state: &AppState,
    req: CreateOffice,
) -> CommandResult<OfficeView> {
    let team_id = req.team_id.clone();
    let team = with_store(state.user_root(), move |conn| {
        teams::get_team(conn, &team_id)?.ok_or_else(|| TeamError::new(TEAM_NOT_FOUND, "团队不存在"))
    })
    .await?;
    let id = new_office_id();
    let title = req
        .title
        .map(|t| t.trim().to_owned())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| team.name.clone());
    thread_manage::create_in_scope(state, id.clone(), title, req.workspace_uuid, true, None)
        .await?;
    let (thread_id, team_id) = (id.clone(), req.team_id);
    let bound = with_store(state.user_root(), move |conn| {
        conversations::bind_conversation(conn, &thread_id, &team_id, store::now_ms())
    })
    .await;
    if let Err(error) = bound {
        if let Err(cleanup) = thread_manage::delete_in_scope(state, &id, false).await {
            tracing::warn!(code = %cleanup.code, "office thread cleanup failed");
        }
        return Err(error);
    }
    get_office(state, &id)
        .await?
        .ok_or_else(|| SerializableError::new(TEAM_CONVERSATION_NOT_FOUND, "办公室写入后读不到"))
}

/// 删除办公室（调用方已持作用域读锁）：在跑时回 `TEAM_CONVERSATION_BUSY`（同图形版流式中不删）；
/// 先删 thread 再解绑，不连带成员 / 子代理对话（Q-286-6）。不是办公室回 `TEAM_CONVERSATION_NOT_FOUND`。
pub(crate) async fn delete_office(state: &AppState, thread_id: &str) -> CommandResult<()> {
    if office_team_id(state, thread_id).await?.is_none() {
        return Err(SerializableError::new(
            TEAM_CONVERSATION_NOT_FOUND,
            "这条对话不属于任何团队",
        ));
    }
    if is_busy(state, thread_id).await {
        return Err(SerializableError::new(
            TEAM_CONVERSATION_BUSY,
            "团队还在工作，停下后再删",
        ));
    }
    thread_manage::delete_in_scope(state, thread_id, false).await?;
    let id = thread_id.to_owned();
    with_store(state.user_root(), move |conn| {
        conversations::unbind_conversation(conn, &id)
    })
    .await
    .map(drop)
}

/// 发送前的同步预校验：绑定、团队、直接派活的成员（[`runtime::check_turn`]，无副作用）。
pub(crate) async fn check_members(
    state: &AppState,
    thread_id: &str,
    direct_member_ids: &[String],
) -> CommandResult<()> {
    let (id, ids) = (thread_id.to_owned(), direct_member_ids.to_vec());
    with_store(state.user_root(), move |conn| {
        runtime::check_turn(conn, &id, &ids)
    })
    .await
}

/// 负责人模型能不能用：配了、不是空串、在可用清单里（同图形版 `isAuthorizedModelKey`）。
pub(crate) fn pick_lead_model(lead_model: Option<&str>, enabled: &[String]) -> Option<String> {
    let model = lead_model.map(str::trim).filter(|m| !m.is_empty())?;
    enabled
        .iter()
        .any(|key| key == model)
        .then(|| model.to_owned())
}

/// 这间办公室这一轮用的模型：负责人配的模型可用就用它，否则 `None`（跟随对话模型），
/// 同图形版 `officeStore.ts::sendOfficeMessage`。读不出来也当 `None`。
pub(crate) async fn office_model_key(state: &AppState, thread_id: &str) -> Option<String> {
    let id = thread_id.to_owned();
    let lead_model = with_store(state.user_root(), move |conn| {
        let Some(binding) = conversations::get_conversation(conn, &id)? else {
            return Ok(None);
        };
        let Some(team) = teams::get_team(conn, &binding.team_id)? else {
            return Ok(None);
        };
        Ok(roles::get_role(conn, &team.lead_role_id)?.and_then(|role| role.model))
    })
    .await
    .ok()
    .flatten()?;
    let enabled = crate::commands::agent::models::enabled_model_keys(state).await;
    pick_lead_model(Some(&lead_model), &enabled)
}

#[cfg(test)]
#[path = "offices_tests.rs"]
mod tests;
