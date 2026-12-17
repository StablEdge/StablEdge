//! 桌面前端登记 / 抢锁 / 了结密钥类卡片的命令（docs/手机随行配对方案.md §6.22）。
//!
//! 三条命令都**不接收、不返回任何值**：值只从手机经 `secret.submit` 进宿主。
#[cfg(feature = "gui")]
use tauri::State;

use super::secret_input::{self, registry};
use super::secret_input_card::{validate, MobileSecretCard, MobileSecretClaim};
use super::secret_input_flow::push_form;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::require_current_scope;
use crate::state::{AccountScopeToken, AppState};

/// 卡片出现时登记：生成一次性 token，把不含值的表单推给有能力的手机。同一张卡重复登记无副作用。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_secret_arm(
    state: State<'_, AppState>,
    card: MobileSecretCard,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    require_current_scope(&state, Some(&scope_token), "mobile_secret_arm")?;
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

/// 桌面卡片保存 / 拒绝之前、手机经 `need.resolve` 拒绝之前抢锁。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_secret_claim(need_id: String) -> CommandResult<MobileSecretClaim> {
    Ok(secret_input::claim(&need_id))
}

/// `reason` 为空：桌面处理失败，把锁放回；否则卡已了结（`answered` / `answered_on_phone` /
/// `expired` / `scope_changed`），移出登记表并让手机收起表单。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn mobile_secret_settle(need_id: String, reason: Option<String>) -> CommandResult<()> {
    secret_input::settle(&need_id, reason.as_deref())
        .map_err(|_| SerializableError::validation("unknown close reason"))
}
