//! 不拿会话写锁的 thread 域只读路由公用的作用域守卫。
//!
//! `conversations_index_lock` 是全局 FIFO 写锁，多会话并发保存时会排出长队；单条 SELECT
//! 由 SQLite 保证原子并受 busy_timeout 兜底，读路由不必排进这条队。账号切换会替换
//! `AccountScope`，所以读前读后各取一次快照：期间换过账号就丢弃结果，不把旧账号的库回给调用方。
//! 单行 CAS 写（cache boundary 提交）同样不排这条队，改拿账号作用域读锁，见 [`write_in_current_scope`]。

use crate::commands::scope_guard::SCOPE_STALE;
use crate::security::error::SecurityError;
use crate::state::{AccountScope, AccountScopeSnapshot};
use std::path::Path;

fn same_storage_scope(left: &AccountScopeSnapshot, right: &AccountScopeSnapshot) -> bool {
    left.principal_key == right.principal_key
        && left.storage_tenant_key == right.storage_tenant_key
        && left.storage_user_key == right.storage_user_key
}

/// 在当前账号作用域的 `user_root` 上执行阻塞读；读的过程中作用域变了返回 `SCOPE_STALE`。
pub(crate) async fn read_in_current_scope<T, F>(
    account_scope: &AccountScope,
    task: &'static str,
    read: F,
) -> Result<T, SecurityError>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, SecurityError> + Send + 'static,
{
    let expected = account_scope.snapshot();
    let user_root = expected.user_root.clone();
    let result = tokio::task::spawn_blocking(move || read(&user_root))
        .await
        .map_err(|error| SecurityError::SandboxExecution(format!("{task}: {error}")))??;
    if !same_storage_scope(&expected, &account_scope.snapshot()) {
        return Err(SecurityError::SandboxExecution(SCOPE_STALE.into()));
    }
    Ok(result)
}

/// 在当前账号作用域的 `user_root` 上执行阻塞写，写入的一致性由写体自己的 IMMEDIATE 事务保证。
///
/// 全程拿账号作用域读锁：账号切换、重置、数据找回要先拿写锁，写到一半 `user_root` 不会换账号。
/// 拿锁前后各取一次快照，等锁期间换过账号返回 `SCOPE_STALE`。
pub(crate) async fn write_in_current_scope<T, E, F>(
    account_scope: &AccountScope,
    scope_write_lock: &tokio::sync::RwLock<()>,
    task: &'static str,
    write: F,
) -> Result<T, E>
where
    T: Send + 'static,
    E: From<SecurityError> + Send + 'static,
    F: FnOnce(&Path) -> Result<T, E> + Send + 'static,
{
    let expected = account_scope.snapshot();
    let _scope_guard = scope_write_lock.read().await;
    let current = account_scope.snapshot();
    if !same_storage_scope(&expected, &current) {
        return Err(SecurityError::SandboxExecution(SCOPE_STALE.into()).into());
    }
    let user_root = current.user_root;
    tokio::task::spawn_blocking(move || write(&user_root))
        .await
        .map_err(|error| SecurityError::SandboxExecution(format!("{task}: {error}")))?
}

#[cfg(test)]
#[path = "scoped_read_tests.rs"]
mod tests;
