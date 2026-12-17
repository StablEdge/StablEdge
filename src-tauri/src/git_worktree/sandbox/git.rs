//! 沙箱槽位专用的 git 子命令：复用目录时切分支、归还时游离与清理、依赖文件指纹。

use std::collections::BTreeMap;
use std::path::Path;

use crate::git_status::exec::stderr_preview;
use crate::security::path_norm::external_string;

use super::super::ops::{self, run_ok};
use super::super::WorktreeError;

/// 依赖清单与锁文件：变了就提醒子代理重装依赖（被忽略的 `node_modules` / `target` 是按旧版本装的）。
pub(super) const DEPENDENCY_FILES: &[&str] = &[
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "Cargo.toml",
    "Cargo.lock",
    "pyproject.toml",
    "requirements.txt",
    "poetry.lock",
    "uv.lock",
    "go.mod",
    "go.sum",
];

/// `git status --porcelain` 每条记录前的「XY 」状态列宽度。
const STATUS_PREFIX_LEN: usize = 3;
/// git 写进冲突文件的起止标记（行首）。
const CONFLICT_MARKERS: [&str; 2] = ["<<<<<<< ", ">>>>>>> "];

/// 新槽位：游离 HEAD 检出 `base`，再在上面切分支（与复用槽位走同一条切分支路径）。
pub(super) async fn add_detached(repo: &Path, dir: &Path, base: &str) -> Result<(), WorktreeError> {
    let dir = external_string(dir);
    run_ok(&["worktree", "add", "--detach", &dir, base], repo)
        .await
        .map(drop)
}

/// 从 `base` 切出新分支。被忽略的文件（依赖、编译产物）不动，这正是复用槽位的意义。
pub(super) async fn switch_create(
    dir: &Path,
    branch: &str,
    base: &str,
) -> Result<(), WorktreeError> {
    run_ok(&["switch", "--no-track", "-c", branch, base], dir)
        .await
        .map(drop)
}

/// 切到已有的分支（主 Agent 建的任务分支、集成分支）。
pub(super) async fn switch_existing(dir: &Path, branch: &str) -> Result<(), WorktreeError> {
    run_ok(&["switch", "--no-guess", branch], dir)
        .await
        .map(drop)
}

/// `rev` 解析成的提交；不存在时为 `None`。
pub(super) async fn commit_of(dir: &Path, rev: &str) -> Result<Option<String>, WorktreeError> {
    let spec = format!("{rev}^{{commit}}");
    let out = ops::run_raw(&["rev-parse", "--verify", "--quiet", &spec], dir).await?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok((out.exit_code == Some(0) && !text.is_empty()).then_some(text))
}

/// `ancestor` 是否已在 `rev` 的历史里。
pub(super) async fn is_ancestor(
    dir: &Path,
    ancestor: &str,
    rev: &str,
) -> Result<bool, WorktreeError> {
    let out = ops::run_raw(&["merge-base", "--is-ancestor", ancestor, rev], dir).await?;
    Ok(out.exit_code == Some(0))
}

fn nul_separated(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|b| *b == 0)
        .filter(|part| !part.is_empty())
        .map(|part| String::from_utf8_lossy(part).into_owned())
        .collect()
}

/// 工作区里未提交的路径（含未跟踪文件），相对仓库根。重命名的新旧路径都算。
pub(super) async fn dirty_paths(dir: &Path) -> Result<Vec<String>, WorktreeError> {
    let out = run_ok_bytes(
        &["status", "--porcelain", "-z", "--untracked-files=all"],
        dir,
    )
    .await?;
    let mut paths = Vec::new();
    let mut parts = nul_separated(&out).into_iter();
    while let Some(entry) = parts.next() {
        let (status, path) = entry.split_at(entry.len().min(STATUS_PREFIX_LEN));
        paths.push(path.to_string());
        // 重命名 / 复制：紧跟一段旧路径。
        if status.starts_with(['R', 'C']) {
            paths.extend(parts.next());
        }
    }
    Ok(paths)
}

/// 两个提交之间变化的文件（不识别重命名：旧路径算删除、新路径算新增）。
pub(super) async fn changed_files(
    dir: &Path,
    from: &str,
    to: &str,
) -> Result<Vec<(char, String)>, WorktreeError> {
    let out = run_ok_bytes(
        &["diff", "--name-status", "--no-renames", "-z", from, to],
        dir,
    )
    .await?;
    let parts = nul_separated(&out);
    Ok(parts
        .chunks(2)
        .filter_map(|pair| match pair {
            [status, path] => Some((status.chars().next().unwrap_or('M'), path.clone())),
            _ => None,
        })
        .collect())
}

/// 合并冲突中的文件。
pub(super) async fn unmerged_files(dir: &Path) -> Result<Vec<String>, WorktreeError> {
    let out = run_ok_bytes(&["diff", "--name-only", "-z", "--diff-filter=U"], dir).await?;
    Ok(nul_separated(&out))
}

/// 冲突文件里还留着冲突标记的那些（子代理改完但没 `git add` 的不算）。
pub(super) async fn files_with_markers(dir: &Path, files: &[String]) -> Vec<String> {
    let mut left = Vec::new();
    for file in files {
        let text = tokio::fs::read(dir.join(file)).await.unwrap_or_default();
        let text = String::from_utf8_lossy(&text);
        if text
            .lines()
            .any(|line| CONFLICT_MARKERS.iter().any(|m| line.starts_with(m)))
        {
            left.push(file.clone());
        }
    }
    left
}

/// `rev:path` 按工作区形态（换行符、smudge 过滤器）取出的内容。
pub(super) async fn worktree_blob(
    dir: &Path,
    rev: &str,
    path: &str,
) -> Result<Vec<u8>, WorktreeError> {
    let spec = format!("{rev}:{path}");
    run_ok_bytes(&["cat-file", "--filters", &spec], dir).await
}

/// 检出了 `branch` 的工作树目录（`git worktree list`）。
pub(super) async fn worktree_holding(
    repo: &Path,
    branch: &str,
) -> Result<Option<std::path::PathBuf>, WorktreeError> {
    let text = run_ok(&["worktree", "list", "--porcelain"], repo).await?;
    let wanted = format!("branch refs/heads/{branch}");
    let mut current: Option<&str> = None;
    for line in text.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            current = Some(path);
        } else if line == wanted {
            return Ok(current.map(std::path::PathBuf::from));
        }
    }
    Ok(None)
}

async fn run_ok_bytes(args: &[&str], dir: &Path) -> Result<Vec<u8>, WorktreeError> {
    let out = ops::run_raw(args, dir).await?;
    if out.exit_code != Some(0) {
        return Err(WorktreeError::new(
            super::super::ERROR_GIT_FAILED,
            format!(
                "git {} 失败: {}",
                args.join(" "),
                stderr_preview(&out.stderr)
            ),
        ));
    }
    Ok(out.stdout)
}

/// 归还：留在当前提交上游离 HEAD，分支不再被这个目录占用，主 Agent 或用户才能检出、合并、删除它。
pub(super) async fn detach(dir: &Path) -> Result<(), WorktreeError> {
    run_ok(&["switch", "--detach"], dir).await.map(drop)
}

/// 清掉未跟踪的临时文件；不带 `-x`，被忽略的依赖目录保留。
pub(super) async fn clean(dir: &Path) -> Result<(), WorktreeError> {
    run_ok(&["clean", "-fd"], dir).await.map(drop)
}

/// 游离 HEAD 上的残留改动没有归属，直接丢弃。
pub(super) async fn discard(dir: &Path) -> Result<(), WorktreeError> {
    run_ok(&["reset", "--hard", "--quiet"], dir).await?;
    clean(dir).await
}

pub(super) async fn current_branch(dir: &Path) -> Result<Option<String>, WorktreeError> {
    let name = run_ok(&["branch", "--show-current"], dir).await?;
    Ok((!name.is_empty()).then_some(name))
}

/// 目录里有改动时收进它所在的分支；游离 HEAD 上的改动丢弃。回收中断的槽位与复用前都走这里。
pub(super) async fn settle_leftovers(dir: &Path, message: &str) -> Result<(), WorktreeError> {
    if !ops::is_dirty(dir).await? {
        return Ok(());
    }
    if current_branch(dir).await?.is_some() {
        ops::commit_all(dir, message).await
    } else {
        discard(dir).await
    }
}

/// 项目目录下依赖文件的 blob 指纹（`git ls-tree` 原样输出）。没有依赖文件时为空串。
pub(super) async fn dependency_state(project_dir: &Path) -> Result<String, WorktreeError> {
    let mut args = vec!["ls-tree", "HEAD", "--"];
    args.extend_from_slice(DEPENDENCY_FILES);
    run_ok(&args, project_dir).await
}

fn parse_state(state: &str) -> BTreeMap<&str, &str> {
    state
        .lines()
        .filter_map(|line| {
            let (meta, path) = line.split_once('\t')?;
            Some((path, meta.split_whitespace().nth(2)?))
        })
        .collect()
}

/// 两次指纹之间变化的依赖文件（新增、删除或内容变化）。
pub(super) fn changed_dependencies(before: &str, after: &str) -> Vec<String> {
    let (before, after) = (parse_state(before), parse_state(after));
    let mut changed: Vec<String> = after
        .iter()
        .filter(|(path, hash)| before.get(*path) != Some(*hash))
        .map(|(path, _)| path.to_string())
        .collect();
    changed.extend(
        before
            .keys()
            .filter(|path| !after.contains_key(*path))
            .map(|path| path.to_string()),
    );
    changed.sort();
    changed
}
