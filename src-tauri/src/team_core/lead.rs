//! 办公室看板与中途发言（自 `team_task.rs` 抽出，图形版命令与终端桥 `team.tasks.list` /
//! `team.lead_message` 共用）：读任务卡片；负责人这一轮还在跑时，把用户的话放进他的收件箱，
//! 由 `team_wait` 交给他。

use super::with_store;
use crate::commands::agent::constants::{defaults, sidecar_codes, sidecar_routes};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use crate::team::codes::{TeamError, TEAM_CONVERSATION_NOT_FOUND, TEAM_INVALID_INPUT};
use crate::team::conversations::get_conversation;
use crate::team::tasks::{self, TeamTask};
use serde::Deserialize;

/// 用户中途发言的字数上限，与普通消息输入框一致。
pub(crate) const LEAD_MESSAGE_MAX_CHARS: usize = 20_000;

const OP: &str = "team_lead_message";

fn require_office(conn: &rusqlite::Connection, thread_id: &str) -> Result<(), TeamError> {
    get_conversation(conn, thread_id)?
        .map(|_| ())
        .ok_or_else(|| TeamError::new(TEAM_CONVERSATION_NOT_FOUND, "这条对话不属于任何团队"))
}

/// 这间办公室的任务卡片，按派出先后。
pub(crate) async fn task_list(state: &AppState, thread_id: String) -> CommandResult<Vec<TeamTask>> {
    with_store(state.user_root(), move |conn| {
        require_office(conn, &thread_id)?;
        Ok(tasks::list_tasks(conn, &thread_id)?)
    })
    .await
}

#[derive(Deserialize)]
struct LeadMessageAck {
    accepted: bool,
}

/// 转交用户的话；返回 `false` 表示这一轮已经不在等了（调用方改成排队发一条新消息）。
/// 走网络，调用方只核对作用域、不持锁。
pub(crate) async fn lead_message(
    state: &AppState,
    thread_id: &str,
    text: &str,
) -> CommandResult<bool> {
    let text = text.trim().to_owned();
    if text.is_empty() || text.chars().count() > LEAD_MESSAGE_MAX_CHARS {
        return Err(SerializableError::new(TEAM_INVALID_INPUT, "消息为空或太长"));
    }
    let check_thread = thread_id.to_owned();
    with_store(state.user_root(), move |conn| {
        require_office(conn, &check_thread)
    })
    .await?;
    let generation = state.sidecar_generation.read().await.ok_or_else(|| {
        SerializableError::retryable(sidecar_codes::OP_FAILED, format!("{OP}: Sidecar 尚未就绪"))
    })?;
    let failed = |step: &str, e: crate::sidecar::SidecarHttpError| {
        SerializableError::new(sidecar_codes::OP_FAILED, format!("{OP}.{step}: {e}"))
    };
    let client = crate::sidecar::SidecarHttp::with_timeout(std::time::Duration::from_secs(
        defaults::APPROVAL_HTTP_TIMEOUT_SECS,
    ))
    .pinned(generation);
    let ack = client
        .post(sidecar_routes::AGENT_TEAM_LEAD_MESSAGE)
        .json(&serde_json::json!({ "thread_id": thread_id, "text": text }))
        .send()
        .await
        .map_err(|e| failed("request", e))?
        .error_for_status()
        .map_err(|e| failed("status", e))?
        .json::<LeadMessageAck>()
        .await
        .map_err(|e| failed("parse", e))?;
    Ok(ack.accepted)
}
