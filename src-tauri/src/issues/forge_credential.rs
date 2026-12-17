//! 宿主共用的 GitHub 取凭据：任务同步、接单、回写都从这里拿令牌，口径只有一份。
//!
//! 只认「设置 › 连接与账号 › 代码托管账号」里 github.com 的账号（按账号自身权限，不看仓库范围）。
//! 有多个时用接单设置里指定的那个（`github.accountKey`，任务同步、接单、回写共用一个身份）；
//! 没指定、或指定的账号已不在时，取登记顺序第一个。没有账号、或账号的令牌缺失时报
//! [`ISSUE_GITHUB_CREDENTIAL_MISSING`]，文案写清去哪连接。
//!
//! 0.4.5 起不再使用任务同步里单独保存的 GitHub 令牌（Q-159）：钥匙串里旧的那一条不读、不迁移、
//! 不删除，这里也拿不到任务同步的保险箱。
//!
//! 令牌只在宿主内存里：只从 Keyring 读，不落盘、不进日志与错误消息、不回传前端。

use super::codes::{IssueError, IssueResult, ISSUE_GITHUB_CREDENTIAL_MISSING};
use super::forge_credential_constants as t;
use super::intake::settings;
use crate::forge::accounts::select_account;
use crate::forge::codes as forge_codes;
use crate::forge::constants::GITHUB_PUBLIC_HOST;
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgeAccountInfo, ForgeError, ForgePlatform};
use rusqlite::Connection;

/// 一份可用的 GitHub 凭据（来自代码托管账号）。不实现 `Clone` / `Serialize`，`Debug` 手写并打码。
pub struct GithubCred {
    pub token: String,
    /// 代码托管账号的 login。
    pub login: String,
    /// 账号自身的「允许明文 http」设置。
    pub allow_insecure_http: bool,
}

impl std::fmt::Debug for GithubCred {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GithubCred")
            .field("token", &t::TOKEN_REDACTED)
            .field("login", &self.login)
            .finish()
    }
}

impl GithubCred {
    /// 界面上「以谁的身份发」：`代码托管账号 <login>`。
    pub fn identity_label(&self) -> String {
        let login = self.login.trim();
        if login.is_empty() {
            t::IDENTITY_FORGE.to_owned()
        } else {
            format!(
                "{}{}{login}",
                t::IDENTITY_FORGE,
                t::IDENTITY_LOGIN_SEPARATOR
            )
        }
    }
}

/// 取凭据要用的存储。`forge` 为 `None` 时按「没有代码托管账号」处理。
pub struct GithubCredEnv<'a> {
    pub forge: Option<&'a AccountStore>,
}

fn missing(message: impl Into<String>) -> IssueError {
    IssueError::new(ISSUE_GITHUB_CREDENTIAL_MISSING, message)
}

fn forge_failed(error: &ForgeError) -> IssueError {
    missing(format!("{}: {}", error.code, error.message))
}

/// 取凭据失败的细分（给设置页显示来源用；错误本身仍是 `error`）。
pub(crate) struct CredFailure {
    pub error: IssueError,
    /// 存储读不了（账号索引、钥匙串、任务库），不等于「没有凭据」。
    pub unreadable: bool,
    /// 代码托管里有 github.com 账号但令牌缺失。
    pub forge_token_missing: bool,
}

impl CredFailure {
    fn unreadable(error: IssueError) -> Self {
        Self {
            error,
            unreadable: true,
            forge_token_missing: false,
        }
    }

    fn missing(message: &str, forge_token_missing: bool) -> Self {
        Self {
            error: missing(message),
            unreadable: false,
            forge_token_missing,
        }
    }
}

/// 代码托管里 github.com 账号的情况。
enum ForgeLookup {
    NoAccount,
    TokenMissing,
    Ready(ForgeAccountInfo, String),
}

/// `pinned`：任务侧指定的账号 `key`。没指定、或指定的账号已不在 github.com 的账号里（被移除、
/// 换了登录名）时，取登记顺序第一个。指定的账号令牌缺失时不换别的账号，照「令牌缺失」处理。
fn lookup_forge(store: Option<&AccountStore>, pinned: Option<&str>) -> IssueResult<ForgeLookup> {
    let Some(store) = store else {
        return Ok(ForgeLookup::NoAccount);
    };
    let accounts = store.list().map_err(|e| forge_failed(&e))?;
    let pick = |preferred: Option<&str>| {
        select_account(
            &accounts,
            Some(ForgePlatform::Github),
            GITHUB_PUBLIC_HOST,
            preferred,
        )
    };
    let chosen = pinned
        .and_then(|key| pick(Some(key)).ok())
        .map_or_else(|| pick(None), Ok);
    let Ok(account) = chosen else {
        return Ok(ForgeLookup::NoAccount);
    };
    match store.token(&account.key) {
        Ok(token) => Ok(ForgeLookup::Ready(account, token)),
        Err(error) if error.code == forge_codes::ACCOUNT_REQUIRED => Ok(ForgeLookup::TokenMissing),
        // 钥匙串读不了不是「令牌缺失」，照「读不了」报，免得被当成没连接。
        Err(error) => Err(forge_failed(&error)),
    }
}

/// 后台循环拉取前调用：把凭据对应账号的 login 写回 `settings.github.login`（认 @ 我、本人评论用），
/// 让识别跟着实际凭据走。只改这一个字段，值相同不写库；日志只记是否改了。返回是否改了。
pub fn follow_login(conn: &Connection, cred: &GithubCred, now: i64) -> IssueResult<bool> {
    let changed = settings::set_github_login(conn, &cred.login, now)?;
    if changed {
        tracing::info!(changed, "issues: GitHub login 跟随代码托管账号");
    } else {
        tracing::debug!(changed, "issues: GitHub login 已是当前凭据");
    }
    Ok(changed)
}

/// 取一份 GitHub 凭据（任务同步、接单、回写、设置页的校验与列仓库都用它），口径见模块说明。
pub fn for_github(conn: &Connection, env: &GithubCredEnv<'_>) -> IssueResult<GithubCred> {
    resolve(conn, env).map_err(|failure| failure.error)
}

/// 给与任务无关的 GitHub 读取用（如第三方 Skill 下载，Q334）：取 github.com 上登记顺序第一个账号；
/// 这里不开任务库，不看任务侧指定的账号。没有账号或令牌缺失时返回 `Ok(None)`，由调用方决定是否
/// 匿名访问；账号索引或钥匙串读不了时返回错误。
pub fn for_github_forge_only(store: &AccountStore) -> IssueResult<Option<GithubCred>> {
    Ok(match lookup_forge(Some(store), None)? {
        ForgeLookup::Ready(account, token) => Some(forge_cred(account, token)),
        ForgeLookup::TokenMissing | ForgeLookup::NoAccount => None,
    })
}

fn forge_cred(account: ForgeAccountInfo, token: String) -> GithubCred {
    GithubCred {
        token,
        login: account.login,
        allow_insecure_http: account.allow_insecure_http,
    }
}

/// [`for_github`] 的本体，失败时带细分。
pub(crate) fn resolve(
    conn: &Connection,
    env: &GithubCredEnv<'_>,
) -> Result<GithubCred, CredFailure> {
    let intake = settings::load(conn).map_err(CredFailure::unreadable)?;
    let pinned = Some(intake.github.account_key.trim()).filter(|key| !key.is_empty());
    match lookup_forge(env.forge, pinned).map_err(CredFailure::unreadable)? {
        ForgeLookup::Ready(account, token) => Ok(forge_cred(account, token)),
        ForgeLookup::TokenMissing => Err(CredFailure::missing(t::CRED_FORGE_TOKEN_MISSING, true)),
        ForgeLookup::NoAccount => Err(CredFailure::missing(t::CRED_NONE, false)),
    }
}
