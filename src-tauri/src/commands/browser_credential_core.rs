//! 密码保管箱的业务入口（C9）：图形版 `browser_credential_*` 命令、手机端账号密码卡
//! （[`super::browser_credential::upsert_for_agent`]）、终端桥 `browser.credentials.*` 都调这里，
//! 写入逻辑只有一份。两种构建都编（图形版命令只是薄壳）。
//!
//! - 写操作的守卫同图形版：`account_scope_write_lock` 读锁 + `require_current_scope`
//!   （[`account_write_guard`]），操作名也同图形版；
//! - 列表不含密码、也不含密文（[`BrowserCredentialSummary`]）；
//! - 密码只以 [`Zeroizing`] 借进来，用完由调用方清零；
//! - owner 隔离：[`Vault::delete`] 与显式 `id` 的 [`Vault::upsert`] 不按 owner 过滤，调用方要求核对时
//!   （[`OwnerCheck::Verify`]，终端桥）先列出这个 owner 的条目比对，不属于它当不存在。图形版照旧
//!   不核对（设置页的 agent 账号列表也用同一个删除命令）。
//!
//! - 增、改、删写成后发 `settings_changed{section: "browser", fields: ["vault"]}`（只有名字，不带条目）。
//!
//! 注意：[`super::browser_credential::open_vault`] 遇到旧主密钥会登记迁移，所以 [`list`] 也可能写一次
//! 凭据登记表，并不是纯只读。

use zeroize::Zeroizing;

use super::browser_credential::store::{self, BrowserCredentialSummary, StoreError, Vault};
use super::browser_credential::{map_store_error, open_vault};
use crate::commands::agent_browser_settings_core::{changed_fields, notify_changed};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::settings_core::SettingsInitiator;
use crate::state::{AccountScopeToken, AppState};

/// scope 守卫里记的操作名（与图形版命令相同）。
const OP_UPSERT: &str = "browser_credential_upsert";
const OP_DELETE: &str = "browser_credential_delete";

/// 显式给了 `id` 时要不要先核对它属于这次的 owner。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnerCheck {
    /// 不核对（图形版、手机端：行为同改造前）。
    Trust,
    /// 先列出这个 owner 的条目比对，不属于它当不存在（终端桥）。
    Verify,
}

/// 一次新增或整条覆盖：每次都要完整的用户名和密码（不支持只改用户名）。
pub struct UpsertInput<'a> {
    /// 空或全空白表示新建（同一域名、owner、用户名已有的行会被覆盖，见 `Vault::upsert`）。
    pub id: Option<&'a str>,
    pub domain: &'a str,
    pub username: &'a str,
    pub password: &'a Zeroizing<String>,
    /// 已规范化的 owner（[`owner`]）。
    pub owner: &'static str,
    pub owner_check: OwnerCheck,
}

/// `owner` 参数规范化：缺省或空为 `user`，另外只认 `agent`；别的值是校验错误。
pub fn owner(raw: Option<&str>) -> CommandResult<&'static str> {
    store::normalize_owner(raw).map_err(map_store_error)
}

/// 列出某 owner 的条目（不含密码），按更新时间倒序。
pub fn list(state: &AppState, owner: &str) -> CommandResult<Vec<BrowserCredentialSummary>> {
    open_vault(state)?.list(owner).map_err(map_store_error)
}

/// 新增或整条覆盖一条记录（`verified` 记为 `true`，同图形版录入）。
pub async fn upsert(
    state: &AppState,
    scope_token: &AccountScopeToken,
    input: UpsertInput<'_>,
    initiator: SettingsInitiator,
) -> CommandResult<BrowserCredentialSummary> {
    let _scope_guard = account_write_guard(state, scope_token, OP_UPSERT).await?;
    let item = upsert_in(&open_vault(state)?, &input).map_err(map_store_error)?;
    notify_changed(changed_fields::VAULT, initiator);
    Ok(item)
}

/// 删除一条记录；`owner` 为 `Some` 时只删属于它的。返回删没删（没有这条或不属于它时 `false`）。
pub async fn delete(
    state: &AppState,
    scope_token: &AccountScopeToken,
    owner: Option<&'static str>,
    id: &str,
    initiator: SettingsInitiator,
) -> CommandResult<bool> {
    let _scope_guard = account_write_guard(state, scope_token, OP_DELETE).await?;
    let deleted = delete_in(&open_vault(state)?, owner, id).map_err(map_store_error)?;
    if deleted {
        notify_changed(changed_fields::VAULT, initiator);
    }
    Ok(deleted)
}

/// 显式 `id`（去空白后非空）。
fn explicit_id(id: Option<&str>) -> Option<&str> {
    id.map(str::trim).filter(|id| !id.is_empty())
}

/// 这条记录是不是这个 owner 的。
fn owns(vault: &Vault, owner: &str, id: &str) -> Result<bool, StoreError> {
    Ok(vault.list(owner)?.iter().any(|row| row.id == id))
}

fn upsert_in(
    vault: &Vault,
    input: &UpsertInput<'_>,
) -> Result<BrowserCredentialSummary, StoreError> {
    if input.owner_check == OwnerCheck::Verify {
        if let Some(id) = explicit_id(input.id) {
            if !owns(vault, input.owner, id)? {
                return Err(StoreError::NotFound);
            }
        }
    }
    vault.upsert(
        input.id,
        input.domain,
        input.username,
        input.password.as_str(),
        input.owner,
        true,
    )
}

fn delete_in(vault: &Vault, owner: Option<&str>, id: &str) -> Result<bool, StoreError> {
    if let Some(owner) = owner {
        if !owns(vault, owner, id)? {
            return Ok(false);
        }
    }
    match vault.delete(id) {
        Ok(()) => Ok(true),
        Err(StoreError::NotFound) => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
#[path = "browser_credential_core_tests.rs"]
mod tests;
