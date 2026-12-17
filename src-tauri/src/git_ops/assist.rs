//! 「让 Agent 处理」的背景（§4.9.1）：宿主收集仓库事实，前端按界面语言拼成一条普通用户消息。
//!
//! 只放脱敏后的事实：仓库根、当前分支、进行中状态、相对路径的冲突文件、领先 / 落后、远端
//! 展示地址（去掉 userinfo）、git 来源；前端传来的输出（已是 `GitStatusError` 里脱敏过的
//! message）再去一次 URL 凭据并截断。不含 diff 内容，Agent 需要时自己读文件。

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_status::op_state::{merge_message, GitExternalOp, GitOperation};
use crate::git_status::remotes::{load_remotes, load_tracking, GitTracking};

use super::auth_env::RepoCtx;
use super::commit_constants as cc;
use super::commit_paths::relative_path;
use super::op_state;
use super::push_urls::display;
use super::switch::current_branch;

/// 触发场景。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitAssistScenario {
    MergeConflict,
    StashConflict,
    HookFailed,
    PushRejected,
    AuthFailed,
    CiFailed,
    /// 用户主动请 Agent 整理并提交选中的改动（不是失败恢复）。
    Commit,
}

/// `git_assist_context` 请求。
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitAssistRequest {
    pub scenario: GitAssistScenario,
    /// 失败输出（前端拿到的已脱敏 message），会再截断。
    pub detail: Option<String>,
    /// 相关文件（如提交时勾选的文件，绝对路径）。
    pub files: Vec<String>,
    /// CI 场景的提交号、运行名称与运行页面链接等补充事实。
    pub extra: Vec<String>,
}

/// `git_assist_context` 响应：结构化事实，前端按语言模板拼成消息。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitAssistContext {
    pub scenario: GitAssistScenario,
    pub root: String,
    pub branch: Option<String>,
    pub operation: GitOperation,
    pub external_op: Option<GitExternalOp>,
    /// 合并信息首行（如 `Merge branch 'feature' into main`）。
    pub merge_title: Option<String>,
    /// 冲突文件（相对仓库根）。
    pub conflicts: Vec<String>,
    /// 相关文件（相对仓库根）。
    pub files: Vec<String>,
    pub tracking: GitTracking,
    /// 远端展示地址（不含凭据）。
    pub remotes: Vec<String>,
    /// 使用的是安装包内置的便携 git。
    pub portable_git: bool,
    pub detail: Option<String>,
    pub extra: Vec<String>,
}

/// 去掉文本里 URL 的 userinfo（`scheme://user:pass@host` → `scheme://host`）。
pub(super) fn strip_url_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find(super::push_constants::URL_SCHEME_SEPARATOR) {
        let split = index + super::push_constants::URL_SCHEME_SEPARATOR.len();
        out.push_str(&rest[..split]);
        rest = &rest[split..];
        let authority_end = rest
            .find(|ch: char| ch == '/' || ch.is_whitespace() || ch == '\'' || ch == '"')
            .unwrap_or(rest.len());
        if let Some(at) = rest[..authority_end].rfind('@') {
            rest = &rest[at + 1..];
        }
    }
    out.push_str(rest);
    out
}

fn truncate_tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(max)).collect()
}

fn relative_list(ctx: &RepoCtx, paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .filter_map(|p| relative_path(&ctx.root, p).ok())
        .take(cc::ASSIST_MAX_FILES)
        .collect()
}

pub(super) async fn context(ctx: &RepoCtx, request: &GitAssistRequest) -> GitAssistContext {
    let branch = current_branch(ctx).await;
    let (state, conflicts) = op_state::current(ctx).await;
    let envs = ctx.env_pairs();
    let (tracking, remotes) = tokio::join!(
        load_tracking(&ctx.root, &envs, branch.as_deref()),
        load_remotes(&ctx.root, &envs)
    );
    let merge_title = merge_message(&ctx.root).and_then(|m| m.lines().next().map(str::to_string));
    GitAssistContext {
        scenario: request.scenario,
        root: ctx.root.to_string_lossy().into_owned(),
        branch,
        operation: state.operation,
        external_op: state.external,
        merge_title,
        conflicts: relative_list(ctx, &conflicts),
        files: relative_list(ctx, &request.files),
        tracking,
        remotes: remotes
            .iter()
            .map(|r| format!("{} {}", r.name, display(&r.display_url)))
            .collect(),
        portable_git: crate::git_bin::is_portable(),
        detail: request
            .detail
            .as_deref()
            .map(|d| truncate_tail(&strip_url_credentials(d), cc::ASSIST_DETAIL_MAX_CHARS)),
        extra: request
            .extra
            .iter()
            .map(|e| strip_url_credentials(e))
            .take(cc::ASSIST_MAX_FILES)
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_credentials_from_urls_in_text() {
        let text = "fatal: unable to access 'https://alice:ghp_secret@github.com/a/b.git/': 403";
        let clean = strip_url_credentials(text);
        assert!(!clean.contains("ghp_secret"));
        assert!(!clean.contains("alice"));
        assert!(clean.contains("https://github.com/a/b.git/"));
        assert_eq!(strip_url_credentials("no url here"), "no url here");
        assert_eq!(
            strip_url_credentials("ssh://git@host/x and https://h/y"),
            "ssh://host/x and https://h/y"
        );
    }

    #[test]
    fn keeps_the_tail_of_long_output() {
        let text = "a".repeat(10) + "END";
        assert_eq!(truncate_tail(&text, 3), "END");
    }
}
