//! 手机提交通过校验后的实际写入：与桌面卡片调用同一批内部函数（钥匙串 / 浏览器金库 / 授权记录）。
//!
//! 失败只回宿主错误码（如 `SECRET_ENV_GROUP_FULL`），**不转发错误信息原文**：底层信息可能来自
//! 令牌校验的网络响应等外部来源，不保证不含输入内容。
use super::secret_input::{code, Armed, CardKind};
use super::secret_input_submit::{Rejection, Submit};
use crate::commands::error::SerializableError;
use crate::commands::scope_guard::{SCOPE_STALE, SCOPE_WRITE_FROZEN};
use crate::commands::{browser_credential, secret_env, secret_env_remote};
use crate::settings_core::SettingsInitiator;
use crate::state::AppState;

/// 成功回执的 `outcome`。
pub const OUTCOME_SAVED: &str = "saved";
pub const OUTCOME_DELETED: &str = "deleted";
pub const OUTCOME_GRANTED: &str = "granted";

/// 写入成功后回给桌面前端、由前端提交给 Agent 的确认标记（与桌面卡片逐字一致）。
pub const MARKER_SECRET_ENV_SAVED: &str = "secret_env_saved";
pub const MARKER_SECRET_ENV_DELETED: &str = "secret_env_deleted";
pub const MARKER_SECRET_ENV_GRANTED: &str = "secret_env_granted";
pub const MARKER_CREDENTIAL_SAVED: &str = "credential_saved";

pub fn outcome_of(kind: CardKind) -> &'static str {
    match kind {
        CardKind::Credential | CardKind::SecretEnv => OUTCOME_SAVED,
        CardKind::SecretEnvDelete => OUTCOME_DELETED,
        CardKind::SecretEnvTokenGrant | CardKind::SecretEnvRemoteGrant => OUTCOME_GRANTED,
    }
}

pub fn marker_of(kind: CardKind) -> &'static str {
    match kind {
        CardKind::Credential => MARKER_CREDENTIAL_SAVED,
        CardKind::SecretEnv => MARKER_SECRET_ENV_SAVED,
        CardKind::SecretEnvDelete => MARKER_SECRET_ENV_DELETED,
        CardKind::SecretEnvTokenGrant | CardKind::SecretEnvRemoteGrant => MARKER_SECRET_ENV_GRANTED,
    }
}

/// 宿主错误 → 回给手机的拒绝：只带错误码。
pub fn rejection_of(error: &SerializableError) -> Rejection {
    let code = if matches!(error.code.as_str(), SCOPE_STALE | SCOPE_WRITE_FROZEN) {
        code::SCOPE_CHANGED
    } else {
        code::STORE_FAILED
    };
    Rejection {
        code,
        reason: Some(error.code.clone()),
    }
}

/// 按卡的种类写入；参数一律取登记值，手机只提供值本身。
pub async fn execute(state: &AppState, armed: &Armed, submit: &Submit) -> Result<(), Rejection> {
    let card = &armed.card;
    let scope = &armed.scope;
    let thread_id = card.thread_id.as_deref();
    let result = match card.kind {
        CardKind::SecretEnv => {
            let target = secret_env::SetTarget {
                description: &card.description,
                group: card.group.as_deref(),
                thread_id,
            };
            let items = submit.named_values(&card.names);
            secret_env::store_values(state, items, target, scope).await
        }
        CardKind::SecretEnvDelete => {
            secret_env::delete_values(state, &card.names, thread_id, scope)
                .await
                .map(|_| ())
        }
        CardKind::SecretEnvTokenGrant => {
            secret_env::grant_token(state, thread_id.unwrap_or_default(), scope).await
        }
        CardKind::SecretEnvRemoteGrant => {
            secret_env_remote::grant_host(state, &card.profile_id, &card.names, scope)
                .await
                .map(|_| ())
        }
        CardKind::Credential => {
            browser_credential::upsert_for_agent(
                state,
                &card.domain,
                submit.username.trim(),
                submit.password.expose(),
                scope,
                // 手机卡片经图形版宿主写入，不是终端发起，按桌面端记。
                SettingsInitiator::Desktop,
            )
            .await
        }
    };
    result.map_err(|error| rejection_of(&error))
}
