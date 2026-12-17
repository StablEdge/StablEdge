//! 提交身份（§4.3 / §4.6）：校验用户填写的姓名与邮箱、写入仓库或全局配置、读取生效身份及来源。
//!
//! 不写占位身份；旧版自动建库留下的占位身份 `StablEdge Agent` 只识别、不改，由前端提示
//! 「将以 xxx 身份提交」并引导配置。

use std::path::Path;

use serde::Serialize;
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;

use super::auth_env::RepoCtx;
use super::commit_constants as cc;
use super::exec::{run_lenient_envs, run_strict_envs};
use super::{codes, constants as c, GitIdentityInput, GitIdentityScope};

/// 生效身份来自哪里。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitIdentitySource {
    /// 仓库级 `.git/config`。
    Local,
    /// 全局或系统配置。
    Global,
    /// 未配置。
    None,
}

/// `git_identity_get` / `git_identity_set` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitIdentityResponse {
    pub name: Option<String>,
    pub email: Option<String>,
    pub source: GitIdentitySource,
    /// 是旧版写入的占位身份，提交前应提示用户。
    pub placeholder: bool,
}

impl GitIdentityResponse {
    /// 姓名和邮箱都有，可以直接提交。
    pub fn complete(&self) -> bool {
        self.name.is_some() && self.email.is_some()
    }
}

pub(super) fn missing_identity(message: impl Into<String>) -> GitStatusError {
    GitStatusError::new(codes::IDENTITY_MISSING, message.into())
}

/// 校验并清理用户填写的身份字段：去首尾空白，不允许空值、换行等控制字符与超长。
fn clean_field(value: &str, field: &str) -> Result<String, GitStatusError> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().any(char::is_control)
        || value.chars().count() > c::IDENTITY_FIELD_MAX_CHARS
    {
        return Err(missing_identity(format!("invalid commit identity {field}")));
    }
    Ok(value.to_string())
}

pub(super) fn clean_identity(
    identity: &GitIdentityInput,
) -> Result<(String, String), GitStatusError> {
    let name = clean_field(&identity.name, c::CFG_USER_NAME_KEY)?;
    let email = clean_field(&identity.email, c::CFG_USER_EMAIL_KEY)?;
    if !email.contains('@') {
        return Err(missing_identity("invalid commit identity user.email"));
    }
    Ok((name, email))
}

/// 读取 `root` 处生效的一项身份配置是否存在（还不是仓库时即全局 / 系统配置）。
pub(super) async fn configured(
    root: &Path,
    key: &str,
    envs: &[(&str, &str)],
) -> Result<bool, GitStatusError> {
    let out = run_lenient_envs(
        &[c::ARG_CONFIG, c::ARG_GET, key],
        root,
        envs,
        codes::CONFIG_FAILED,
        "config --get",
    )
    .await?;
    Ok(out.exit_code == Some(0) && !String::from_utf8_lossy(&out.stdout).trim().is_empty())
}

pub(super) async fn write_identity(
    root: &Path,
    scope_flag: &str,
    name: &str,
    email: &str,
    envs: &[(&str, &str)],
) -> Result<(), GitStatusError> {
    for (key, value) in [(c::CFG_USER_NAME_KEY, name), (c::CFG_USER_EMAIL_KEY, email)] {
        run_strict_envs(
            &[c::ARG_CONFIG, scope_flag, key, value],
            root,
            envs,
            codes::CONFIG_FAILED,
            "config user identity",
        )
        .await?;
    }
    Ok(())
}

async fn read_value(ctx: &RepoCtx, scope: Option<&str>, key: &str) -> Option<String> {
    let mut args = vec![c::ARG_CONFIG];
    args.extend(scope);
    args.extend([c::ARG_GET, key]);
    let out = ctx
        .run(&args, DEFAULT_TIMEOUT, codes::CONFIG_FAILED, c::ARG_CONFIG)
        .await
        .ok()?;
    let value = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.exit_code == Some(0) && !value.is_empty()).then_some(value)
}

/// 当前仓库生效的身份与来源（仓库级优先）。
pub(super) async fn get_identity(ctx: &RepoCtx) -> GitIdentityResponse {
    let (name, email, local_name) = tokio::join!(
        read_value(ctx, None, c::CFG_USER_NAME_KEY),
        read_value(ctx, None, c::CFG_USER_EMAIL_KEY),
        read_value(ctx, Some(c::ARG_LOCAL), c::CFG_USER_NAME_KEY),
    );
    let source = match (&name, &local_name) {
        (_, Some(_)) => GitIdentitySource::Local,
        (Some(_), None) => GitIdentitySource::Global,
        (None, None) => GitIdentitySource::None,
    };
    let placeholder = name.as_deref() == Some(cc::PLACEHOLDER_IDENTITY_NAME);
    GitIdentityResponse {
        name,
        email,
        source,
        placeholder,
    }
}

/// 写入身份（默认只写当前仓库）；返回写入后的生效身份。
pub(super) async fn set_identity(
    ctx: &RepoCtx,
    identity: &GitIdentityInput,
) -> Result<GitIdentityResponse, GitStatusError> {
    let (name, email) = clean_identity(identity)?;
    let flag = match identity.scope {
        GitIdentityScope::Local => c::ARG_LOCAL,
        GitIdentityScope::Global => c::ARG_GLOBAL,
    };
    write_identity(&ctx.root, flag, &name, &email, &ctx.env_pairs()).await?;
    Ok(get_identity(ctx).await)
}

/// 提交 / 合并前的身份检查：姓名或邮箱缺失时返回 `IDENTITY_MISSING`。
pub(super) async fn require_identity(ctx: &RepoCtx) -> Result<(), GitStatusError> {
    if get_identity(ctx).await.complete() {
        Ok(())
    } else {
        Err(missing_identity(
            "no git commit identity configured; ask the user for name and email",
        ))
    }
}
