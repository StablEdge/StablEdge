//! 本地 git 状态（只读）：CI/CD 与本地项目对齐用——当前分支 / HEAD / upstream / 领先数 /
//! 未提交改动 / CI 配置是否与远端版本不同。

use std::collections::BTreeSet;
use std::path::Path;

use crate::forge::types::{ForgeError, ForgeResult};
use crate::git_status::exec::run_git_envs;
use crate::git_status::member_scope::member_git_env;
use crate::git_status::remotes::{load_head_commit, load_tracking, GitTracking};

const ARG_SYMBOLIC_REF: &[&str] = &["symbolic-ref", "--short", "-q", "HEAD"];
const ARG_STATUS: &[&str] = &["status", "--porcelain=v1", "--untracked-files=normal"];
const ARG_DIFF_NAMES: &[&str] = &["diff", "--name-only"];
const PATHSPEC_SEPARATOR: &str = "--";
/// porcelain v1 每行前 3 个字符是状态与空格。
const PORCELAIN_PREFIX_LEN: usize = 3;
const RENAME_ARROW: &str = " -> ";

/// 本地 HEAD 与跟踪状态。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LocalHead {
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub tracking: GitTracking,
}

impl LocalHead {
    /// 当前分支已发布到远端（有 upstream 且没有被删）。
    pub fn published(&self) -> bool {
        self.tracking.upstream.is_some() && !self.tracking.upstream_gone
    }
}

pub(crate) async fn envs(repo_root: &Path) -> ForgeResult<Vec<(String, String)>> {
    let env = member_git_env(repo_root)?.ok_or_else(|| {
        ForgeError::new(
            crate::git_ops::codes::NOT_A_REPO,
            "目标目录不是 git 仓库".into(),
        )
    })?;
    Ok(env
        .pairs()
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect())
}

fn borrow(envs: &[(String, String)]) -> Vec<(&str, &str)> {
    envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()
}

async fn stdout(repo_root: &Path, args: &[&str], envs: &[(&str, &str)]) -> Option<String> {
    let out = run_git_envs(args, repo_root, envs).await.ok()?;
    (out.exit_code == Some(0)).then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

pub async fn head(repo_root: &Path) -> ForgeResult<LocalHead> {
    let owned = envs(repo_root).await?;
    let envs = borrow(&owned);
    let branch = stdout(repo_root, ARG_SYMBOLIC_REF, &envs)
        .await
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let commit = load_head_commit(repo_root, &envs).await;
    let tracking = load_tracking(repo_root, &envs, branch.as_deref()).await;
    Ok(LocalHead {
        branch,
        commit,
        tracking,
    })
}

/// porcelain 输出 → 路径集合（重命名取新路径，去掉引号）。
pub fn parse_porcelain(text: &str) -> BTreeSet<String> {
    text.lines()
        .filter(|l| l.len() > PORCELAIN_PREFIX_LEN)
        .map(|l| {
            let path = &l[PORCELAIN_PREFIX_LEN..];
            let path = path.rsplit(RENAME_ARROW).next().unwrap_or(path);
            path.trim_matches('"').to_string()
        })
        .collect()
}

/// 未提交改动的路径（可限定 pathspec）。
pub async fn dirty_paths(repo_root: &Path, pathspecs: &[&str]) -> ForgeResult<BTreeSet<String>> {
    let owned = envs(repo_root).await?;
    let mut args: Vec<&str> = ARG_STATUS.to_vec();
    if !pathspecs.is_empty() {
        args.push(PATHSPEC_SEPARATOR);
        args.extend_from_slice(pathspecs);
    }
    Ok(stdout(repo_root, &args, &borrow(&owned))
        .await
        .map(|s| parse_porcelain(&s))
        .unwrap_or_default())
}

/// 与 upstream 不同（未推送提交 + 未提交改动）的 CI 配置路径。
pub async fn modified_against_upstream(
    repo_root: &Path,
    upstream: Option<&str>,
    pathspecs: &[&str],
) -> ForgeResult<BTreeSet<String>> {
    let mut out = dirty_paths(repo_root, pathspecs).await?;
    if let Some(upstream) = upstream {
        let owned = envs(repo_root).await?;
        let mut args: Vec<&str> = ARG_DIFF_NAMES.to_vec();
        args.push(upstream);
        args.push(PATHSPEC_SEPARATOR);
        args.extend_from_slice(pathspecs);
        if let Some(text) = stdout(repo_root, &args, &borrow(&owned)).await {
            out.extend(
                text.lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(str::to_string),
            );
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_paths() {
        let text = " M a.txt\n?? new dir/b.yml\nR  old.yml -> .github/workflows/new.yml\nA  \"sp ace.yml\"\n";
        let paths = parse_porcelain(text);
        assert!(paths.contains("a.txt"));
        assert!(paths.contains("new dir/b.yml"));
        assert!(paths.contains(".github/workflows/new.yml"));
        assert!(paths.contains("sp ace.yml"));
        assert_eq!(paths.len(), 4);
    }

    #[test]
    fn published_requires_live_upstream() {
        let mut head = LocalHead::default();
        assert!(!head.published());
        head.tracking.upstream = Some("origin/main".into());
        assert!(head.published());
        head.tracking.upstream_gone = true;
        assert!(!head.published());
    }
}
