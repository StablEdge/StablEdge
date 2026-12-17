//! `/secure/team/role-experience` — 团队角色的经验（`team.db`）：派活前取相关的几条，验收通过后新增或合并。
//!
//! 与角色记忆路由一样，每次请求都按 thread 的团队绑定核对角色。界面上的看与删走宿主命令，不经这里。

use super::super::{auth, SecurityState};
use crate::security::error::SecurityError;
use crate::team::codes::TeamError;
use crate::team::role_experience::{
    add_experience, mark_used, merge_experience, related_experience, RoleExperience,
};
use crate::team::role_memory::check_role_in_thread;
use crate::team::store;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

const DEFAULT_RELATED_LIMIT: u32 = 3;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum RoleExperienceAction {
    /// 与一段文字相关的经验；`mark_used` 为真时记一次「派活时用过」。
    Related {
        text: String,
        limit: Option<u32>,
        #[serde(default)]
        mark_used: bool,
    },
    Add {
        title: String,
        #[serde(default)]
        body: String,
        #[serde(default)]
        keywords: Vec<String>,
    },
    Merge {
        experience_id: String,
        title: String,
        #[serde(default)]
        body: String,
        #[serde(default)]
        keywords: Vec<String>,
    },
}

#[derive(Debug, Deserialize)]
pub(crate) struct RoleExperienceRequest {
    thread_id: String,
    role_id: String,
    #[serde(flatten)]
    action: RoleExperienceAction,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct RoleExperienceResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    entries: Option<Vec<RoleExperience>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    entry: Option<RoleExperience>,
}

fn handle(
    conn: &rusqlite::Connection,
    request: RoleExperienceRequest,
) -> Result<RoleExperienceResponse, TeamError> {
    let RoleExperienceRequest {
        thread_id,
        role_id,
        action,
    } = request;
    let role = role_id.trim();
    check_role_in_thread(conn, thread_id.trim(), role)?;
    let now = store::now_ms();
    Ok(match action {
        RoleExperienceAction::Related {
            text,
            limit,
            mark_used: used,
        } => {
            let entries =
                related_experience(conn, role, &text, limit.unwrap_or(DEFAULT_RELATED_LIMIT))?;
            if used {
                let ids: Vec<String> = entries.iter().map(|entry| entry.id.clone()).collect();
                mark_used(conn, role, &ids, now)?;
            }
            RoleExperienceResponse {
                entries: Some(entries),
                ..Default::default()
            }
        }
        RoleExperienceAction::Add {
            title,
            body,
            keywords,
        } => RoleExperienceResponse {
            entry: Some(add_experience(conn, role, &title, &body, keywords, now)?),
            ..Default::default()
        },
        RoleExperienceAction::Merge {
            experience_id,
            title,
            body,
            keywords,
        } => RoleExperienceResponse {
            entry: Some(merge_experience(
                conn,
                role,
                &experience_id,
                &title,
                &body,
                keywords,
                now,
            )?),
            ..Default::default()
        },
    })
}

/// `POST /secure/team/role-experience`
pub(crate) async fn role_experience(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<RoleExperienceRequest>,
) -> Result<Json<RoleExperienceResponse>, SecurityError> {
    if !auth::token_matches(auth::supplied_token(&headers), &state.security_token) {
        return Err(SecurityError::Unauthorized(
            "team role experience requires sidecar token".into(),
        ));
    }
    let user_root = state.user_root();
    let response = tokio::task::spawn_blocking(move || {
        let conn = store::open(&user_root).map_err(SecurityError::Validation)?;
        handle(&conn, request).map_err(|error| {
            SecurityError::Validation(format!("{}: {}", error.code, error.message))
        })
    })
    .await
    .map_err(|error| {
        SecurityError::SandboxExecution(format!("team role experience task: {error}"))
    })??;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_dispatches_on_action() {
        let raw = r#"{"thread_id":"t","role_id":"r","action":"related","text":"修登录"}"#;
        let request: RoleExperienceRequest = serde_json::from_str(raw).unwrap();
        assert!(matches!(
            request.action,
            RoleExperienceAction::Related { ref text, limit: None, mark_used: false } if text == "修登录"
        ));
        let raw = r#"{"thread_id":"t","role_id":"r","action":"delete","experience_id":"e"}"#;
        assert!(serde_json::from_str::<RoleExperienceRequest>(raw).is_err());
    }
}
