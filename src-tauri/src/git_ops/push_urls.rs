//! 远端与推送地址配置（§4.10.4、§6）：添加远端、添加 / 移除推送地址，以及推送时按展示地址
//! 找回原始地址。
//!
//! git 的特性：远端**第一次**加 `pushurl` 后原 `url` 就不再用于推送。因此该远端还没有任何
//! `pushurl` 时，先把现有 `url` 写成第一个 `pushurl` 再加新地址；移除到只剩一个且等于 `url`
//! 时清掉全部 `pushurl`，回到默认状态。地址拒绝内嵌密码，避免把凭据写进 `.git/config`；
//! 接受哪些地址见 `push_url_validate.rs`。只写仓库级配置。

use serde::Serialize;
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;
use crate::git_status::forge::parse_remote_url;

use super::auth_env::RepoCtx;
use super::push_constants as pc;
use super::push_url_validate::{invalid_url, validate_url};
use super::{codes, constants as c};

/// 推送地址增删后的结果（地址均已脱敏）。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitPushUrlsResponse {
    pub remote: String,
    pub fetch_url: String,
    /// 实际推送的地址；没有配置 `pushurl` 时只有 `fetch_url` 一项。
    pub push_urls: Vec<String>,
}

/// 展示用地址（去掉 userinfo）。
pub(super) fn display(raw: &str) -> String {
    parse_remote_url(raw).display_url
}

async fn config_all(ctx: &RepoCtx, key: &str) -> Vec<String> {
    let args = [c::ARG_CONFIG, pc::ARG_GET_ALL, key];
    match ctx
        .run(&args, DEFAULT_TIMEOUT, codes::REMOTE_FAILED, c::ARG_CONFIG)
        .await
    {
        Ok(out) if out.exit_code == Some(0) => String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

fn key(remote: &str, suffix: &str) -> String {
    format!("{}{remote}{suffix}", pc::CFG_REMOTE_PREFIX)
}

/// 已配置的远端名。
pub(super) async fn remote_names(ctx: &RepoCtx) -> Vec<String> {
    match ctx
        .run(
            &[pc::ARG_REMOTE],
            DEFAULT_TIMEOUT,
            codes::REMOTE_FAILED,
            pc::ARG_REMOTE,
        )
        .await
    {
        Ok(out) if out.exit_code == Some(0) => String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

/// 要求远端已存在（防止把任意字符串当远端名传给 git）。
pub(super) async fn require_remote(ctx: &RepoCtx, remote: &str) -> Result<(), GitStatusError> {
    if remote_names(ctx).await.iter().any(|name| name == remote) {
        Ok(())
    } else {
        Err(GitStatusError::new(
            codes::INVALID_REF,
            format!("远端不存在: {remote}"),
        ))
    }
}

pub(super) async fn fetch_url(ctx: &RepoCtx, remote: &str) -> Option<String> {
    config_all(ctx, &key(remote, pc::CFG_URL_SUFFIX))
        .await
        .into_iter()
        .next()
}

/// 实际推送的原始地址：有 `pushurl` 用它们，否则用 `url`。
pub(super) async fn effective_push_urls(ctx: &RepoCtx, remote: &str) -> Vec<String> {
    let push = config_all(ctx, &key(remote, pc::CFG_PUSHURL_SUFFIX)).await;
    if !push.is_empty() {
        return push;
    }
    fetch_url(ctx, remote).await.into_iter().collect()
}

/// 按展示地址（或原始地址）找回原始推送地址。
pub(super) async fn find_raw_push_url(ctx: &RepoCtx, remote: &str, shown: &str) -> Option<String> {
    effective_push_urls(ctx, remote)
        .await
        .into_iter()
        .find(|raw| raw == shown || display(raw) == shown)
}

async fn snapshot(ctx: &RepoCtx, remote: &str) -> GitPushUrlsResponse {
    GitPushUrlsResponse {
        remote: remote.to_string(),
        fetch_url: fetch_url(ctx, remote)
            .await
            .map(|u| display(&u))
            .unwrap_or_default(),
        push_urls: effective_push_urls(ctx, remote)
            .await
            .iter()
            .map(|u| display(u))
            .collect(),
    }
}

async fn set_url(ctx: &RepoCtx, args: &[&str]) -> Result<(), GitStatusError> {
    ctx.run_ok(args, DEFAULT_TIMEOUT, codes::REMOTE_FAILED, pc::ARG_SET_URL)
        .await
        .map(|_| ())
}

/// 添加推送地址；第一次添加时先保留原 `url`。
pub(super) async fn add_push_url(
    ctx: &RepoCtx,
    remote: &str,
    url: &str,
) -> Result<GitPushUrlsResponse, GitStatusError> {
    require_remote(ctx, remote).await?;
    let url = validate_url(url)?;
    let existing = config_all(ctx, &key(remote, pc::CFG_PUSHURL_SUFFIX)).await;
    if existing.iter().any(|raw| raw == &url) {
        return Ok(snapshot(ctx, remote).await);
    }
    let base = [
        pc::ARG_REMOTE,
        pc::ARG_SET_URL,
        pc::ARG_ADD_FLAG,
        pc::ARG_PUSH_FLAG,
        remote,
    ];
    if existing.is_empty() {
        if let Some(original) = fetch_url(ctx, remote).await {
            if original != url {
                set_url(ctx, &[&base[..], &[original.as_str()]].concat()).await?;
            }
        }
    }
    set_url(ctx, &[&base[..], &[url.as_str()]].concat()).await?;
    Ok(snapshot(ctx, remote).await)
}

fn regex_literal(raw: &str) -> String {
    let mut out = String::from(pc::REGEX_ANCHOR_START);
    for ch in raw.chars() {
        if pc::REGEX_META.contains(&ch) {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push_str(pc::REGEX_ANCHOR_END);
    out
}

/// 移除推送地址（参数为展示地址）；只剩原 `url` 时清掉全部 `pushurl`。
pub(super) async fn remove_push_url(
    ctx: &RepoCtx,
    remote: &str,
    shown: &str,
) -> Result<GitPushUrlsResponse, GitStatusError> {
    require_remote(ctx, remote).await?;
    let existing = config_all(ctx, &key(remote, pc::CFG_PUSHURL_SUFFIX)).await;
    let Some(raw) = existing
        .iter()
        .find(|raw| *raw == shown || display(raw) == shown)
    else {
        return Err(invalid_url(format!("没有这个推送地址: {shown}")));
    };
    let pattern = regex_literal(raw);
    set_url(
        ctx,
        &[
            pc::ARG_REMOTE,
            pc::ARG_SET_URL,
            pc::ARG_DELETE_FLAG,
            pc::ARG_PUSH_FLAG,
            remote,
            &pattern,
        ],
    )
    .await?;
    let remaining = config_all(ctx, &key(remote, pc::CFG_PUSHURL_SUFFIX)).await;
    let original = fetch_url(ctx, remote).await;
    if remaining.len() == 1 && original.as_deref() == remaining.first().map(String::as_str) {
        let push_key = key(remote, pc::CFG_PUSHURL_SUFFIX);
        ctx.run_ok(
            &[c::ARG_CONFIG, pc::ARG_UNSET_ALL, &push_key],
            DEFAULT_TIMEOUT,
            codes::REMOTE_FAILED,
            c::ARG_CONFIG,
        )
        .await?;
    }
    Ok(snapshot(ctx, remote).await)
}

fn valid_remote_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name.chars().count() <= pc::REMOTE_NAME_MAX_CHARS
        && name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
}

/// 添加远端（发布到新建的平台仓库、或粘贴远端地址）。
pub(super) async fn add_remote(
    ctx: &RepoCtx,
    name: &str,
    url: &str,
) -> Result<GitPushUrlsResponse, GitStatusError> {
    if !valid_remote_name(name) {
        return Err(GitStatusError::new(
            codes::INVALID_REF,
            format!("远端名不合法: {name}"),
        ));
    }
    let url = validate_url(url)?;
    if remote_names(ctx)
        .await
        .iter()
        .any(|existing| existing == name)
    {
        return Err(GitStatusError::new(
            codes::INVALID_REF,
            format!("远端已存在: {name}"),
        ));
    }
    ctx.run_ok(
        &[pc::ARG_REMOTE, pc::ARG_REMOTE_ADD, name, &url],
        DEFAULT_TIMEOUT,
        codes::REMOTE_FAILED,
        pc::ARG_REMOTE,
    )
    .await?;
    Ok(snapshot(ctx, name).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_regex_meta() {
        assert_eq!(
            regex_literal("https://h.com/a+b(1).git"),
            r"^https://h\.com/a\+b\(1\)\.git$"
        );
    }

    #[test]
    fn remote_names_are_whitelisted() {
        assert!(valid_remote_name("origin"));
        assert!(valid_remote_name("my.mirror-1"));
        assert!(!valid_remote_name("-x"));
        assert!(!valid_remote_name("a b"));
        assert!(!valid_remote_name(""));
    }
}
