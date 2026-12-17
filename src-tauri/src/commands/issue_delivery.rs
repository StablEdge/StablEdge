//! 任务投递的宿主命令：前端认领 → 以普通用户消息发出 → 结算。
//! 归属判定与跨对话来信一致（[`crate::peer::inbox::window_may_deliver`]）。

use crate::commands::error::CommandResult;
use crate::commands::issue_store::with_store;
use crate::commands::storage::thread_model_key;
use crate::issues::model::IssueDeliveryClaim;
use crate::issues::{delivery, events, store};
use crate::state::AppState;
use rusqlite::OptionalExtension;
use tauri::{State, Window};

fn thread_workspace(user_root: &std::path::Path, thread_id: &str) -> Option<Option<String>> {
    let conn = crate::storage::db::open_user_db(user_root).ok()?;
    conn.query_row(
        "SELECT workspace_uuid FROM thread WHERE id = ?1",
        [thread_id],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

fn owned_by(caller: &str, user_root: &std::path::Path, thread_id: &str) -> bool {
    thread_workspace(user_root, thread_id)
        .is_some_and(|ws| crate::peer::inbox::window_may_deliver(caller, thread_id, ws.as_deref()))
}

/// 认领到投递时带上对话自己记住的模型（任务新开对话时选的）。读不到不挡投递，记 warn 后按窗口默认。
pub(super) fn with_thread_model(
    mut claim: IssueDeliveryClaim,
    user_root: &std::path::Path,
    thread_id: &str,
) -> IssueDeliveryClaim {
    if claim.claim_id.is_none() {
        return claim;
    }
    let remembered = crate::storage::db::open_user_db(user_root)
        .and_then(|conn| thread_model_key(&conn, thread_id));
    match remembered {
        Ok(key) => claim.thread_model_key = key,
        Err(error) => {
            tracing::warn!(thread_id = %thread_id, error = %error, "read issue thread model")
        }
    }
    claim
}

/// 认领 `thread_id` 的下一条任务投递。不归调用窗口投递、对话已不在时返回空认领。
#[tauri::command]
#[specta::specta]
pub async fn issue_delivery_claim(
    window: Window,
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<IssueDeliveryClaim> {
    let caller = window.label().to_owned();
    let claim = with_store(state.user_root(), move |conn, root| {
        if !owned_by(&caller, root, &thread_id) {
            return Ok(delivery::empty_claim(None));
        }
        let claim = delivery::claim(conn, &thread_id, store::now_ms())?;
        Ok(with_thread_model(claim, root, &thread_id))
    })
    .await?;
    // Agent 开工或续跑：同事派来的任务重新拉一次上级关系（定「允许运行命令和联网」的默认值）。
    super::team_colleague::refresh_for_claim(&state, &claim).await;
    Ok(claim)
}

/// 结算认领：`delivered=true` 表示用户段已落盘，推进水位；`false` 退避或标为投递失败。
#[tauri::command]
#[specta::specta]
pub async fn issue_delivery_settle(
    state: State<'_, AppState>,
    claim_id: String,
    delivered: bool,
) -> CommandResult<()> {
    let issue_id = with_store(state.user_root(), move |conn, _| {
        delivery::settle(conn, &claim_id, delivered, store::now_ms())
    })
    .await?;
    events::changed(&issue_id);
    Ok(())
}

/// 调用窗口应当投递、且还有排队任务消息的对话。
#[tauri::command]
#[specta::specta]
pub async fn issue_delivery_pending(
    window: Window,
    state: State<'_, AppState>,
) -> CommandResult<Vec<String>> {
    let caller = window.label().to_owned();
    with_store(state.user_root(), move |conn, root| {
        Ok(delivery::pending_threads(conn)?
            .into_iter()
            .filter(|thread| owned_by(&caller, root, thread))
            .collect())
    })
    .await
}
