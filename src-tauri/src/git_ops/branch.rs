//! 分支列表：本地分支（上游、领先 / 落后、被其他工作树占用）与远程分支。
//!
//! 只读本地 refs，不触网；远端最新状态由调用方先 `git_fetch`。

use std::path::Path;

use serde::Serialize;
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::member_scope::same_canonical_dir;
use crate::git_status::remotes::parse_tracking;

use super::auth_env::RepoCtx;
use super::codes;
use super::sync_constants as sc;
use crate::git_status::exec::DEFAULT_TIMEOUT;

/// 本地分支。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub upstream_gone: bool,
    pub is_current: bool,
    /// 已被另一个工作树检出时为该工作树路径（不能在这里切换过去）。
    pub checked_out_at: Option<String>,
}

/// 远程分支（本地尚无对应跟踪分支的那些）。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitRemoteBranchInfo {
    /// 短名，如 `origin/release-1.2`。
    pub name: String,
    pub remote: String,
    /// 去掉远端前缀后的分支名，如 `release-1.2`。
    pub branch: String,
}

/// `git_branches` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchesResponse {
    /// 当前分支；游离 HEAD 时为 `None`。
    pub current: Option<String>,
    pub local: Vec<GitBranchInfo>,
    pub remote: Vec<GitRemoteBranchInfo>,
    /// 工作区是否有未提交改动（含未跟踪文件），决定切换前是否询问。
    pub dirty: bool,
}

pub(super) async fn list_branches(root: &Path) -> Result<GitBranchesResponse, GitStatusError> {
    let ctx = RepoCtx::open(root)?;
    let local_args = [
        sc::ARG_FOR_EACH_REF,
        sc::ARG_SORT_RECENT,
        sc::LOCAL_BRANCH_FORMAT,
        sc::REFS_HEADS,
    ];
    let remote_args = [
        sc::ARG_FOR_EACH_REF,
        sc::REMOTE_BRANCH_FORMAT,
        sc::REFS_REMOTES,
    ];
    let (local_out, remote_out, remote_names, worktrees, dirty) = tokio::join!(
        run_text(&ctx, &local_args),
        run_text(&ctx, &remote_args),
        run_text(&ctx, &[sc::ARG_REMOTE]),
        run_text(&ctx, &[sc::ARG_WORKTREE, sc::ARG_LIST, sc::ARG_PORCELAIN]),
        is_dirty(&ctx),
    );
    let mut local = parse_local_branches(&local_out?);
    let occupied = parse_worktrees(&worktrees.unwrap_or_default());
    for branch in &mut local {
        branch.checked_out_at = occupied
            .iter()
            .find(|(path, name)| name == &branch.name && !same_canonical_dir(Path::new(path), root))
            .map(|(path, _)| path.clone());
    }
    let names: Vec<String> = remote_names
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    let remote = parse_remote_branches(&remote_out?, &names, &local);
    Ok(GitBranchesResponse {
        current: local.iter().find(|b| b.is_current).map(|b| b.name.clone()),
        local,
        remote,
        dirty: dirty?,
    })
}

async fn run_text(ctx: &RepoCtx, args: &[&str]) -> Result<String, GitStatusError> {
    let out = ctx
        .run_ok(args, DEFAULT_TIMEOUT, codes::BRANCHES_FAILED, args[0])
        .await?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// 工作区是否有任何未提交改动。
pub(super) async fn is_dirty(ctx: &RepoCtx) -> Result<bool, GitStatusError> {
    let text = run_text(ctx, &[sc::ARG_STATUS, sc::ARG_PORCELAIN_V1]).await?;
    Ok(!text.trim().is_empty())
}

fn parse_local_branches(text: &str) -> Vec<GitBranchInfo> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split('\0');
            let name = fields.next()?.trim();
            if name.is_empty() {
                return None;
            }
            let upstream = fields.next().unwrap_or_default();
            let track = fields.next().unwrap_or_default();
            let head = fields.next().unwrap_or_default();
            let tracking = parse_tracking(upstream, track);
            Some(GitBranchInfo {
                name: name.to_string(),
                upstream: tracking.upstream,
                ahead: tracking.ahead,
                behind: tracking.behind,
                upstream_gone: tracking.upstream_gone,
                is_current: head.trim() == sc::HEAD_MARKER,
                checked_out_at: None,
            })
        })
        .collect()
}

/// `git worktree list --porcelain` → `(工作树路径, 检出的分支名)`。
fn parse_worktrees(text: &str) -> Vec<(String, String)> {
    let mut result = Vec::new();
    let mut path: Option<String> = None;
    for line in text.lines() {
        if let Some(p) = line.strip_prefix(sc::WORKTREE_LINE_PREFIX) {
            path = Some(p.to_string());
        } else if let Some(reference) = line.strip_prefix(sc::WORKTREE_BRANCH_PREFIX) {
            if let (Some(p), Some(name)) = (&path, reference.strip_prefix(sc::REFS_HEADS_PREFIX)) {
                result.push((p.clone(), name.to_string()));
            }
        }
    }
    result
}

/// 远程分支：跳过 `origin/HEAD` 之类的符号引用，以及本地已有同名或已跟踪的分支。
fn parse_remote_branches(
    text: &str,
    remote_names: &[String],
    local: &[GitBranchInfo],
) -> Vec<GitRemoteBranchInfo> {
    text.lines()
        .filter_map(|line| {
            let (reference, symref) = line.split_once('\0').unwrap_or((line, ""));
            if !symref.trim().is_empty() {
                return None;
            }
            let short = reference.strip_prefix(sc::REFS_REMOTES_PREFIX)?;
            let remote = remote_names
                .iter()
                .filter(|name| short.starts_with(&format!("{name}/")))
                .max_by_key(|name| name.len())?;
            let branch = &short[remote.len() + 1..];
            let tracked = local
                .iter()
                .any(|b| b.name == branch || b.upstream.as_deref() == Some(short));
            (!tracked).then(|| GitRemoteBranchInfo {
                name: short.to_string(),
                remote: remote.clone(),
                branch: branch.to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_local_branches_with_tracking() {
        let text = "main\0origin/main\0behind 1\0*\nfeature/login\0\0\0 \n";
        let branches = parse_local_branches(text);
        assert_eq!(branches.len(), 2);
        assert!(branches[0].is_current);
        assert_eq!(branches[0].behind, 1);
        assert_eq!(branches[1].upstream, None);
        assert!(!branches[1].is_current);
    }

    #[test]
    fn parses_worktree_porcelain() {
        let text = "worktree /repo\nHEAD abc\nbranch refs/heads/main\n\n\
worktree /repo-fork\nHEAD def\nbranch refs/heads/feature/x\n\nworktree /detached\nHEAD 123\ndetached\n";
        let worktrees = parse_worktrees(text);
        assert_eq!(worktrees.len(), 2);
        assert_eq!(
            worktrees[1],
            ("/repo-fork".to_string(), "feature/x".to_string())
        );
    }

    #[test]
    fn remote_branches_skip_symrefs_and_tracked() {
        let local = parse_local_branches("main\0origin/main\0\0*\n");
        let text = "refs/remotes/origin/HEAD\0refs/remotes/origin/main\n\
refs/remotes/origin/main\0\nrefs/remotes/origin/release/1.2\0\nrefs/remotes/my/mirror/dev\0\n";
        let names = vec!["origin".to_string(), "my/mirror".to_string()];
        let remote = parse_remote_branches(text, &names, &local);
        assert_eq!(remote.len(), 2);
        assert_eq!(remote[0].branch, "release/1.2");
        assert_eq!(remote[1].remote, "my/mirror");
        assert_eq!(remote[1].branch, "dev");
    }
}
