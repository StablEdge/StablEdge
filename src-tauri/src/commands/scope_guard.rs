//! Account-scoped write authorization shared by mutating commands.

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopePhase, AccountScopeToken, AppState};

pub const SCOPE_STALE: &str = "SCOPE_STALE";
pub const SCOPE_WRITE_FROZEN: &str = "SCOPE_WRITE_FROZEN";
pub const MAINTENANCE_ACTIVE: &str = "MAINTENANCE_ACTIVE";

/// 只查维护期：给不属于任何账号的机器级写入用（如登录页「恢复官方登录页」），
/// 它们不要 scope token，但数据维护期间同样不许写。
pub fn require_not_in_maintenance(state: &AppState, operation: &'static str) -> CommandResult<()> {
    if state.maintenance_active() {
        return Err(SerializableError::retryable(
            MAINTENANCE_ACTIVE,
            format!("数据维护期间禁止普通写入（{operation}）"),
        ));
    }
    Ok(())
}

pub fn require_current_scope(
    state: &AppState,
    token: Option<&AccountScopeToken>,
    operation: &'static str,
) -> CommandResult<()> {
    require_not_in_maintenance(state, operation)?;
    if state.account_scope_phase() != AccountScopePhase::Idle {
        return Err(SerializableError::retryable(
            SCOPE_WRITE_FROZEN,
            format!("账号切换期间禁止写入（{operation}）"),
        ));
    }
    check_scope_token(token, operation, |token| {
        state.account_scope_token_is_current(token)
    })
}

/// token 存在性与时效判定（不含维护 / 切换阶段）。拆成纯函数是为了在构造不出
/// `AppState` 的单测里覆盖缺 token / token 错 / token 对三条路径（Q161⑧）。
fn check_scope_token(
    token: Option<&AccountScopeToken>,
    operation: &'static str,
    is_current: impl FnOnce(&AccountScopeToken) -> bool,
) -> CommandResult<()> {
    let token = token.ok_or_else(|| {
        SerializableError::new(
            SCOPE_STALE,
            format!("写入缺少账号作用域 token（{operation}）"),
        )
    })?;
    if !is_current(token) {
        tracing::warn!(
            operation,
            token_generation = token.generation,
            "rejected stale account-scoped write"
        );
        return Err(SerializableError::new(
            SCOPE_STALE,
            format!("写入所属账号作用域已失效（{operation}）"),
        ));
    }
    Ok(())
}

/// Holds the account-scope read lock for the whole write, so an account switch drains it first.
/// Account switches wait on this lock without a timeout; do not hold it across network I/O.
pub async fn account_write_guard<'a>(
    state: &'a AppState,
    token: &AccountScopeToken,
    operation: &'static str,
) -> CommandResult<tokio::sync::RwLockReadGuard<'a, ()>> {
    let guard = state.account_scope_write_lock.read().await;
    require_current_scope(state, Some(token), operation)?;
    Ok(guard)
}

/// Sync commands cannot await the drain; a pending or running switch rejects the write as
/// retryable instead of blocking the command thread.
pub fn account_write_guard_sync<'a>(
    state: &'a AppState,
    token: &AccountScopeToken,
    operation: &'static str,
) -> CommandResult<tokio::sync::RwLockReadGuard<'a, ()>> {
    let guard = state.account_scope_write_lock.try_read().map_err(|_| {
        SerializableError::retryable(
            SCOPE_WRITE_FROZEN,
            format!("账号切换期间禁止写入（{operation}）"),
        )
    })?;
    require_current_scope(state, Some(token), operation)?;
    Ok(guard)
}

#[cfg(test)]
mod tests {
    use super::{check_scope_token, SCOPE_STALE};
    use crate::state::{AccountScopeSnapshot, AccountScopeToken};

    const OP: &str = "chat_attachment_copy_local";
    const GENERATION: u64 = 7;

    fn current_snapshot() -> AccountScopeSnapshot {
        AccountScopeSnapshot {
            auth_tenant_id: "tenant-a".into(),
            principal_key: "principal-a".into(),
            storage_tenant_key: "st-a".into(),
            storage_user_key: "su-a".into(),
            ..AccountScopeSnapshot::default()
        }
    }

    fn check(token: Option<&AccountScopeToken>) -> Result<(), String> {
        let snapshot = current_snapshot();
        check_scope_token(token, OP, |token| token.matches(&snapshot, GENERATION))
            .map_err(|error| error.code)
    }

    #[test]
    fn scope_token_missing_is_rejected_as_stale() {
        assert_eq!(check(None), Err(SCOPE_STALE.to_string()));
    }

    #[test]
    fn scope_token_wrong_account_or_generation_is_rejected() {
        let other = AccountScopeSnapshot {
            principal_key: "principal-b".into(),
            ..current_snapshot()
        };
        let wrong_account = AccountScopeToken::from_snapshot(&other, GENERATION);
        let old_generation = AccountScopeToken::from_snapshot(&current_snapshot(), GENERATION - 1);
        assert_eq!(check(Some(&wrong_account)), Err(SCOPE_STALE.to_string()));
        assert_eq!(check(Some(&old_generation)), Err(SCOPE_STALE.to_string()));
    }

    #[test]
    fn scope_token_current_is_accepted() {
        let token = AccountScopeToken::from_snapshot(&current_snapshot(), GENERATION);
        assert_eq!(check(Some(&token)), Ok(()));
    }
}
