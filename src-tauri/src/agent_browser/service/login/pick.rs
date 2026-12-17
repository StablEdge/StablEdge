//! `login` 的选号（Q-80）：站点 + 可选用户名 → 保管箱里 owner=agent 的一个账号，
//! 或直接交回 agent 的结果（没有账号 → `NeedsCredentials`；多个账号未指定 → `NeedsAccountChoice`）。
//! 匹配与排序规则在存储层 [`Vault::pick_for_domain`]；这里只做线程切换与结果映射。

use super::{store_err, LoginOutcome};
use crate::agent_browser::AgentBrowserError;
use crate::commands::browser_credential::store::pick::AccountPick;
use crate::commands::browser_credential::store::{CredentialSecret, Vault, OWNER_AGENT};
use crate::security::keyring::ScopedVaultKey;
use std::path::PathBuf;

/// `login` 要登录的站点与可选账号。
#[derive(Debug, Clone, Copy)]
pub struct LoginAccount<'a> {
    pub domain: &'a str,
    /// 同站点有多个 agent 账号时指定用哪个：只去首尾空白、区分大小写（与保存口径一致）。
    pub username: Option<&'a str>,
}

impl<'a> LoginAccount<'a> {
    pub fn new(domain: &'a str, username: Option<&'a str>) -> Self {
        Self { domain, username }
    }
}

/// 只给域名：不指定账号。
impl<'a> From<&'a str> for LoginAccount<'a> {
    fn from(domain: &'a str) -> Self {
        Self::new(domain, None)
    }
}

/// `(domain, username)`：Gateway 路由直接由请求体字段转换。
impl<'a> From<(&'a str, Option<&'a str>)> for LoginAccount<'a> {
    fn from((domain, username): (&'a str, Option<&'a str>)) -> Self {
        Self::new(domain, username)
    }
}

/// 在阻塞线程里打开保管箱选号。`Ok(Err(outcome))` 表示不填表，把 `outcome` 原样交回 agent。
pub(super) async fn pick_secret(
    root: PathBuf,
    vault: ScopedVaultKey,
    domain: &str,
    username: Option<&str>,
) -> Result<Result<CredentialSecret, LoginOutcome>, AgentBrowserError> {
    let (key_id, key, legacy_key) = vault;
    let (domain, username) = (domain.to_string(), username.map(str::to_string));
    let picked = tokio::task::spawn_blocking(move || {
        Vault::open_with_rekey(&root, &key_id, &key, legacy_key.as_ref())?.pick_for_domain(
            &domain,
            OWNER_AGENT,
            username.as_deref(),
        )
    })
    .await
    .map_err(|e| AgentBrowserError::Internal(e.to_string()))?
    .map_err(store_err)?;
    Ok(match picked {
        AccountPick::Secret(secret) => Ok(secret),
        AccountPick::Missing => Err(LoginOutcome::NeedsCredentials),
        AccountPick::Choose(candidates) => Err(LoginOutcome::NeedsAccountChoice { candidates }),
    })
}

#[cfg(test)]
mod tests;
