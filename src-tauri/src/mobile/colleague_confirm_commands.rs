//! 桌面前端登记 / 抢锁 / 了结可在手机上确认的同事卡（同事三线接口 §6）。
#[cfg(feature = "gui")]
use tauri::State;

use super::colleague_confirm::{claim, registry, settle};
use super::colleague_confirm_card::{validate, MobileColleagueCard, MobileColleagueClaim};
use super::colleague_confirm_flow::push_form;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::require_current_scope;
use crate::state::{AccountScopeToken, AppState};

/// 卡片出现时登记：生成一次性 token，把脱敏后的表单推给有能力的手机。同一张卡重复登记只跟上截止时间。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_colleague_arm(
    state: State<'_, AppState>,
    card: MobileColleagueCard,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    require_current_scope(&state, Some(&scope_token), "mobile_colleague_arm")?;
    validate(&card)
        .map_err(|field| SerializableError::validation(format!("invalid card field: {field}")))?;
    let armed = registry()
        .arm(card, scope_token)
        .map_err(|why| SerializableError::validation(format!("cannot arm card: {why}")))?;
    if let Some(armed) = armed {
        push_form(None, &armed);
    }
    Ok(())
}

/// 桌面卡片发送 / 取消之前、手机经 `need.resolve` 取消之前抢锁。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_colleague_claim(need_id: String) -> CommandResult<MobileColleagueClaim> {
    Ok(claim(&need_id))
}

/// `reason` 为空：处理失败，把锁放回（手机确认的回 `colleague_send_failed`）；否则卡已了结
/// （`answered` / `answered_on_phone` / `expired` / `scope_changed`），移出登记表、回执在等的手机、
/// 让其余手机收起表单。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_colleague_settle(need_id: String, reason: Option<String>) -> CommandResult<()> {
    settle(&need_id, reason.as_deref())
        .map_err(|_| SerializableError::validation("unknown close reason"))
}
