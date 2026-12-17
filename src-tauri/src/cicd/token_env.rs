//! 代码托管令牌与密钥环境变量打通（方案 §13.3）。
//!
//! `GH_TOKEN` / `GITLAB_TOKEN` 不在 secret_env 里单独存值，而是映射到代码托管账号（`forge`）：
//! - 列表：作为预置条目出现（来源 [`c::TOKEN_ENV_SOURCE`]），有该平台的账号即为可用；
//! - 登记 / 替换：先用令牌调平台的用户接口校验，再连接或更新账号；删除条目即断开账号；
//! - 注入：按对话所在仓库的远端对齐账号取令牌；每条对话第一次注入前要用户确认一次，
//!   CI/CD 对话记在绑定的 `token_grant` 上，其余对话记在本进程内存里。
//!   没有可用账号时先拒绝（[`prepare_values`]），不让用户对一条注定失败的命令点授权。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::codes;
use super::constants as c;
use super::resolve;
use super::service::Ctx;
use crate::forge::accounts::{add_account, candidates, AccountAddInput};
use crate::forge::types::{ForgeAccountInfo, ForgeError, ForgePlatform, ForgeResult};
use crate::security::secret_env::{SecretEnvEntry, SecretValue};

/// 一个代码托管令牌变量。
pub struct TokenEnv {
    pub name: &'static str,
    pub platform: ForgePlatform,
    pub default_host: &'static str,
    pub label: &'static str,
}

pub const TOKEN_ENVS: &[TokenEnv] = &[
    TokenEnv {
        name: c::GH_TOKEN_ENV,
        platform: ForgePlatform::Github,
        default_host: c::GITHUB_DEFAULT_HOST,
        label: c::GITHUB_LABEL,
    },
    TokenEnv {
        name: c::GITLAB_TOKEN_ENV,
        platform: ForgePlatform::Gitlab,
        default_host: c::GITLAB_DEFAULT_HOST,
        label: c::GITLAB_LABEL,
    },
];

pub fn token_env(name: &str) -> Option<&'static TokenEnv> {
    TOKEN_ENVS.iter().find(|env| env.name == name)
}

fn unknown(name: &str) -> ForgeError {
    ForgeError::new(
        codes::NOT_AVAILABLE,
        format!("`{name}` 不是代码托管令牌变量"),
    )
}

/// 拆成（代码托管令牌，其余变量），各自保持原顺序。
pub fn split(names: &[String]) -> (Vec<String>, Vec<String>) {
    names
        .iter()
        .cloned()
        .partition(|name| token_env(name).is_some())
}

/// 本会话能注入哪些 secret_env：外部任务会话（Q315，`issues::exec_cap` 推导出封顶，含已放开到
/// local_edit 与查不清）一个都不注入——代码托管令牌和用户手工添加的条目一样丢掉、不报错。
/// 放开的是执行能力，不交出密钥。日志只记被丢掉的变量名与个数，不记值。
pub fn names_for_session(names: &[String], external_session: bool) -> Vec<String> {
    if external_session && !names.is_empty() {
        tracing::info!(
            target: c::LOG_TARGET,
            skipped = names.len(),
            names = ?names,
            "secret_env skipped for external issue session"
        );
        return Vec::new();
    }
    names.to_vec()
}

/// 列表里的预置条目：有该平台的账号即可用；用途列出对应的账号（`login@host`）。
pub fn preset_entries(accounts: &[ForgeAccountInfo]) -> Vec<SecretEnvEntry> {
    TOKEN_ENVS
        .iter()
        .map(|env| {
            let connected: Vec<&ForgeAccountInfo> = accounts
                .iter()
                .filter(|account| account.platform == env.platform)
                .collect();
            let added_at = connected
                .iter()
                .filter_map(|account| chrono::DateTime::parse_from_rfc3339(&account.added_at).ok())
                .map(|time| time.timestamp_millis())
                .max()
                .unwrap_or_default();
            SecretEnvEntry {
                name: env.name.to_string(),
                description: connected
                    .iter()
                    .map(|account| format!("{}@{}", account.login, account.host))
                    .collect::<Vec<_>>()
                    .join(", "),
                group: None,
                group_id: None,
                created_at_ms: added_at,
                updated_at_ms: added_at,
                available: !connected.is_empty(),
                source: Some(c::TOKEN_ENV_SOURCE.to_string()),
            }
        })
        .collect()
}

/// 完整列表：手动录入的同名旧条目让位给预置条目，按名字排序。
pub fn merge_entries(
    mut entries: Vec<SecretEnvEntry>,
    accounts: &[ForgeAccountInfo],
) -> Vec<SecretEnvEntry> {
    entries.retain(|entry| token_env(&entry.name).is_none());
    entries.extend(preset_entries(accounts));
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    entries
}

fn bound_repo(ctx: &Ctx, thread_id: Option<&str>) -> Option<PathBuf> {
    let binding = ctx.store.conversation(thread_id?).ok()??;
    Some(PathBuf::from(binding.repo_root))
}

/// 令牌对应的主机：GitLab 在 CI/CD 对话里取所绑仓库的远端主机（远端是 GitLab 或看不出平台时），
/// 其余情况为默认主机。
pub async fn target_host(ctx: &Ctx, env: &TokenEnv, thread_id: Option<&str>) -> String {
    if env.platform == ForgePlatform::Gitlab {
        if let Some(repo) = bound_repo(ctx, thread_id) {
            if let Ok(resolved) = resolve::resolve(&ctx.accounts, &ctx.store, &repo).await {
                let project = resolved.project;
                let gitlab_like = matches!(project.platform, None | Some(ForgePlatform::Gitlab));
                if let (true, Some(host)) = (gitlab_like, project.host) {
                    return host;
                }
            }
        }
    }
    env.default_host.to_string()
}

/// 用令牌连接或更新账号：先调平台的用户接口校验，通过后令牌写入钥匙串。
pub async fn connect(
    ctx: &Ctx,
    name: &str,
    token: &str,
    thread_id: Option<&str>,
) -> ForgeResult<ForgeAccountInfo> {
    let env = token_env(name).ok_or_else(|| unknown(name))?;
    let host = target_host(ctx, env, thread_id).await;
    let input = AccountAddInput {
        platform: env.platform,
        host: &host,
        token,
        allow_insecure_http: false,
    };
    add_account(&ctx.accounts, input).await
}

/// 删除条目即断开账号：对话里断开目标主机的账号，设置页（没有对话）断开该平台的全部账号。
/// 返回断开的个数。
pub async fn disconnect(ctx: &Ctx, name: &str, thread_id: Option<&str>) -> ForgeResult<usize> {
    let env = token_env(name).ok_or_else(|| unknown(name))?;
    let accounts = ctx.accounts.list()?;
    let keys: Vec<String> = match thread_id {
        Some(_) => {
            let host = target_host(ctx, env, thread_id).await;
            candidates(&accounts, Some(env.platform), &host)
                .into_iter()
                .map(|account| account.key.clone())
                .collect()
        }
        None => accounts
            .iter()
            .filter(|account| account.platform == env.platform)
            .map(|account| account.key.clone())
            .collect(),
    };
    for key in &keys {
        ctx.accounts.remove(key)?;
        if let Err(error) = ctx.store.forget_account(key) {
            tracing::warn!(target: c::LOG_TARGET, code = %error.code, "清理 CI/CD 绑定失败");
        }
    }
    Ok(keys.len())
}

/// 注入用哪个账号：仓库远端对齐到的账号是该平台时用它，否则用默认主机上的第一个账号。
pub fn pick_account(
    env: &TokenEnv,
    aligned: Option<&ForgeAccountInfo>,
    accounts: &[ForgeAccountInfo],
) -> ForgeResult<ForgeAccountInfo> {
    if let Some(account) = aligned.filter(|account| account.platform == env.platform) {
        return Ok(account.clone());
    }
    candidates(accounts, Some(env.platform), env.default_host)
        .first()
        .map(|account| (*account).clone())
        .ok_or_else(|| {
            ForgeError::new(
                crate::forge::codes::ACCOUNT_REQUIRED,
                format!(
                    "{name} 不可用：还没有连接 {label} 账号，命令未执行。\
                     请用户在「设置 › 远程」连接 {label}，或用 secret_env 的 request 登记 {name}，\
                     连上后再重试",
                    name = env.name,
                    label = env.label,
                ),
            )
        })
}

/// 每个令牌变量要用的账号；任一变量没有可用账号就返回 `FORGE_ACCOUNT_REQUIRED`。
/// 仓库取 CI/CD 对话所绑的仓库，否则取命令目录。只看账号列表，不读令牌。
async fn pick_accounts(
    ctx: &Ctx,
    names: &[String],
    cwd: &Path,
    thread_id: Option<&str>,
) -> ForgeResult<Vec<(String, ForgeAccountInfo)>> {
    let repo = bound_repo(ctx, thread_id).unwrap_or_else(|| cwd.to_path_buf());
    let aligned = resolve::resolve(&ctx.accounts, &ctx.store, &repo)
        .await
        .ok()
        .and_then(|resolved| resolved.account);
    let accounts = ctx.accounts.list()?;
    names
        .iter()
        .map(|name| {
            let env = token_env(name).ok_or_else(|| unknown(name))?;
            Ok((
                name.clone(),
                pick_account(env, aligned.as_ref(), &accounts)?,
            ))
        })
        .collect()
}

/// 注入前的宿主侧检查与取值，顺序固定：
/// 1. 每个令牌都要有可用账号，没有就直接 `FORGE_ACCOUNT_REQUIRED`（sidecar 不会弹授权卡）；
/// 2. 本对话已授权，否则 `CICD_TOKEN_GRANT_REQUIRED`（sidecar 据此弹卡）；
/// 3. 最后才从钥匙串取令牌。
pub async fn prepare_values(
    ctx: &Ctx,
    names: &[String],
    cwd: &Path,
    thread_id: Option<&str>,
) -> ForgeResult<Vec<SecretValue>> {
    let picked = pick_accounts(ctx, names, cwd, thread_id).await?;
    require_grant(ctx, thread_id)?;
    let mut values = Vec::with_capacity(picked.len());
    for (name, account) in picked {
        // 设备码令牌快过期时先刷新，免得注入一份马上失效的令牌。
        let (value, _) =
            crate::forge::oauth::refresh::fresh_token(&ctx.accounts, &account.key, false).await?;
        values.push(SecretValue { name, value });
    }
    Ok(values)
}

fn memory_grants() -> &'static Mutex<HashSet<String>> {
    static GRANTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    GRANTS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 本对话是否已授权注入代码托管令牌。
pub fn granted(ctx: &Ctx, thread_id: &str) -> bool {
    let persisted =
        matches!(ctx.store.conversation(thread_id), Ok(Some(binding)) if binding.token_grant);
    persisted
        || memory_grants()
            .lock()
            .map(|set| set.contains(thread_id))
            .unwrap_or(false)
}

/// 用户确认后记录授权：CI/CD 对话写进绑定，其余对话记在内存。
pub fn grant(ctx: &Ctx, thread_id: &str) -> ForgeResult<()> {
    if !ctx.store.grant_token(thread_id)? {
        if let Ok(mut set) = memory_grants().lock() {
            set.insert(thread_id.to_string());
        }
    }
    Ok(())
}

/// 注入前检查授权；没有对话（无法记录授权）也按未授权处理。
pub fn require_grant(ctx: &Ctx, thread_id: Option<&str>) -> ForgeResult<()> {
    match thread_id {
        Some(thread_id) if granted(ctx, thread_id) => Ok(()),
        _ => Err(ForgeError::new(
            codes::TOKEN_GRANT_REQUIRED,
            "本对话第一次向命令注入代码托管令牌，需要用户确认一次".into(),
        )),
    }
}

#[cfg(test)]
#[path = "token_env_tests.rs"]
mod tests;
