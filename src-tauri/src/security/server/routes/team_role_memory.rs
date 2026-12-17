//! `/secure/team/role-memory` — 团队角色自己的长期记忆（`team.db`），与用户记忆路由完全分开。
//!
//! 每次请求都按 thread 的团队绑定核对角色：只有这条办公室对话所属团队的负责人或成员能读写，
//! 模型填不了别人的角色 id（角色 id 由 sidecar 从本轮团队快照里取）。

use super::super::{auth, SecurityState};
use crate::security::error::SecurityError;
use crate::team::codes::{TeamError, TEAM_ROLE_MEMORY_CONFLICT};
use crate::team::role_memory::{
    append_role_memory, check_role_in_thread, forget_role_memory, get_role_memory,
    list_role_memory, search_role_memory, update_role_memory, RoleMemoryEntry,
};
use crate::team::store;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

const DEFAULT_SEARCH_LIMIT: u32 = 10;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum RoleMemoryAction {
    List,
    Search {
        query: String,
        limit: Option<u32>,
    },
    Get {
        memory_id: String,
    },
    Append {
        text: String,
        #[serde(default)]
        tags: Vec<String>,
    },
    Update {
        memory_id: String,
        text: String,
        tags: Option<Vec<String>>,
        expected_revision: i64,
    },
    Forget {
        memory_id: String,
        expected_revision: i64,
    },
}

#[derive(Debug, Deserialize)]
pub(crate) struct RoleMemoryRequest {
    thread_id: String,
    role_id: String,
    #[serde(flatten)]
    action: RoleMemoryAction,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct RoleMemoryResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    entries: Option<Vec<RoleMemoryEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<RoleMemoryEntry>,
}

fn security_error(error: TeamError) -> SecurityError {
    let message = format!("{}: {}", error.code, error.message);
    if error.code == TEAM_ROLE_MEMORY_CONFLICT {
        SecurityError::Conflict(message)
    } else {
        SecurityError::Validation(message)
    }
}

fn handle(
    conn: &rusqlite::Connection,
    request: RoleMemoryRequest,
) -> Result<RoleMemoryResponse, TeamError> {
    let RoleMemoryRequest {
        thread_id,
        role_id,
        action,
    } = request;
    check_role_in_thread(conn, thread_id.trim(), role_id.trim())?;
    let role = role_id.trim();
    let now = store::now_ms();
    Ok(match action {
        RoleMemoryAction::List => RoleMemoryResponse {
            entries: Some(list_role_memory(conn, role)?),
            ..Default::default()
        },
        RoleMemoryAction::Search { query, limit } => RoleMemoryResponse {
            entries: Some(search_role_memory(
                conn,
                role,
                &query,
                limit.unwrap_or(DEFAULT_SEARCH_LIMIT),
            )?),
            ..Default::default()
        },
        RoleMemoryAction::Get { memory_id } => RoleMemoryResponse {
            entry: get_role_memory(conn, role, &memory_id)?,
            ..Default::default()
        },
        RoleMemoryAction::Append { text, tags } => RoleMemoryResponse {
            entry: Some(append_role_memory(conn, role, &text, tags, now)?),
            ..Default::default()
        },
        RoleMemoryAction::Update {
            memory_id,
            text,
            tags,
            expected_revision,
        } => RoleMemoryResponse {
            entry: Some(update_role_memory(
                conn,
                role,
                &memory_id,
                &text,
                tags,
                expected_revision,
                now,
            )?),
            ..Default::default()
        },
        RoleMemoryAction::Forget {
            memory_id,
            expected_revision,
        } => {
            forget_role_memory(conn, role, &memory_id, Some(expected_revision))?;
            RoleMemoryResponse::default()
        }
    })
}

/// `POST /secure/team/role-memory`
pub(crate) async fn role_memory(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<RoleMemoryRequest>,
) -> Result<Json<RoleMemoryResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "team role memory requires sidecar token".into(),
        ));
    }
    let user_root = state.user_root();
    let response = tokio::task::spawn_blocking(move || {
        let conn = store::open(&user_root).map_err(SecurityError::Validation)?;
        handle(&conn, request).map_err(security_error)
    })
    .await
    .map_err(|error| {
        SecurityError::SandboxExecution(format!("team role memory task: {error}"))
    })??;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_dispatches_on_action() {
        let raw = r#"{"thread_id":"t","role_id":"r","action":"search","query":"蓝色"}"#;
        let request: RoleMemoryRequest = serde_json::from_str(raw).unwrap();
        assert!(matches!(
            request.action,
            RoleMemoryAction::Search { ref query, limit: None } if query == "蓝色"
        ));
        let raw = r#"{"thread_id":"t","role_id":"r","action":"drop_all"}"#;
        assert!(serde_json::from_str::<RoleMemoryRequest>(raw).is_err());
    }
}
