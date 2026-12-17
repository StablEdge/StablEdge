//! git 子进程执行与编排。
//!
//! 固定参数白名单（不接受外部任意 git 参数），`current_dir` 为已校验的工作区
//! 根，带超时与 `kill_on_drop`，stderr 截断脱敏。区分四种结果：
//!
//! - git 不在 PATH → `is_repo = false` + `unavailable_reason = git_not_found`；
//! - 非 git 仓库（rev-parse 退出码 128）→ `is_repo = false`；
//! - 成功 → `is_repo = true` + changes；
//! - spawn 异常 / 非预期退出 / 超时 → [`GitStatusError`]。

use std::path::{Path, PathBuf};

use super::error::GitStatusError;
use super::exec::{exec_failed, run_error, run_git_envs, GitRunError};
use super::member_scope::{assert_repo_bound_to_member, member_git_env};
use super::{codes, constants, op_state, parser, remotes, GitStatusResponse, RepoMeta};

/// 在已校验的成员根上加载 git 状态。没有独立 `.git` 时返回非仓库，不向上穿透。
pub async fn load_status(root: &Path) -> Result<GitStatusResponse, GitStatusError> {
    let Some(env) = member_git_env(root)? else {
        return Ok(GitStatusResponse::not_a_repo());
    };
    let envs = env.pairs();

    // 1) 定位仓库根，并强制等于成员根。
    let toplevel = match run_git_envs(
        &[constants::ARG_REV_PARSE, constants::ARG_SHOW_TOPLEVEL],
        root,
        &envs,
    )
    .await
    {
        Ok(out) if out.exit_code == Some(0) => {
            PathBuf::from(String::from_utf8_lossy(&out.stdout).trim().to_string())
        }
        Ok(out) if out.exit_code == Some(constants::NOT_A_REPO_EXIT_CODE) => {
            return Ok(GitStatusResponse::not_a_repo());
        }
        Ok(out) => return Err(exec_failed("rev-parse", &out)),
        Err(GitRunError::NotFound) => {
            tracing::info!(
                target: "git_status",
                "git 不在 PATH，文件树 diff 徽标降级为不可用"
            );
            return Ok(GitStatusResponse::unavailable(
                constants::UNAVAILABLE_GIT_NOT_FOUND,
            ));
        }
        Err(e) => return Err(run_error("rev-parse", e).expect("non-NotFound mapped")),
    };
    assert_repo_bound_to_member(root, &toplevel)?;

    // 2) 读取工作区状态。
    let output = match run_git_envs(
        &[
            constants::ARG_STATUS,
            constants::ARG_PORCELAIN_V1,
            constants::ARG_UNTRACKED_ALL,
            constants::ARG_NUL_TERMINATED,
        ],
        &toplevel,
        &envs,
    )
    .await
    {
        Ok(out) if out.exit_code == Some(0) => out,
        Ok(out) => return Err(exec_failed("status", &out)),
        Err(e) => return Err(run_error("status", e).unwrap_or_else(exec_failed_not_found)),
    };

    let stdout = truncate_stdout(output.stdout);
    let changes = parser::parse_porcelain_z(&toplevel, &stdout);
    let conflicts = parser::parse_unmerged_z(&toplevel, &stdout);
    let op = op_state::detect_for_root(root, !conflicts.is_empty());
    let meta = load_meta(&toplevel, &envs).await;
    let mut response =
        GitStatusResponse::repo(toplevel.to_string_lossy().to_string(), meta, changes);
    response.operation = op.operation;
    response.external_op = op.external;
    response.conflicts = conflicts;
    Ok(response)
}

/// 展示元数据并发读取；上游 / 短提交号依赖分支结果，放在第二轮。
pub(crate) async fn load_meta(repo_root: &Path, envs: &[(&str, &str)]) -> RepoMeta {
    let (branch, user_name, user_email, remotes) = tokio::join!(
        load_branch(repo_root, envs),
        load_config_value(repo_root, envs, constants::ARG_USER_NAME),
        load_config_value(repo_root, envs, constants::ARG_USER_EMAIL),
        remotes::load_remotes(repo_root, envs)
    );
    let detached = branch.is_none();
    let (tracking, head_commit, head_short) = tokio::join!(
        remotes::load_tracking(repo_root, envs, branch.as_deref()),
        remotes::load_head_commit(repo_root, envs),
        async {
            if detached {
                remotes::load_head_short(repo_root, envs).await
            } else {
                None
            }
        }
    );
    RepoMeta {
        branch,
        user_name,
        user_email,
        remotes,
        tracking,
        head_commit,
        head_short,
    }
}

/// 展示元数据为 best-effort：失败不应抹掉已成功取得的工作区改动状态。
async fn load_branch(repo_root: &Path, envs: &[(&str, &str)]) -> Option<String> {
    let output = run_git_envs(
        &[constants::ARG_BRANCH, constants::ARG_SHOW_CURRENT],
        repo_root,
        envs,
    )
    .await
    .ok()?;
    if output.exit_code != Some(0) {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!branch.is_empty()).then_some(branch)
}

async fn load_config_value(repo_root: &Path, envs: &[(&str, &str)], key: &str) -> Option<String> {
    let output = run_git_envs(
        &[constants::ARG_CONFIG, constants::ARG_GET, key],
        repo_root,
        envs,
    )
    .await
    .ok()?;
    if output.exit_code != Some(0) {
        return None;
    }
    let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// status 阶段不应再遇到 git 不存在（rev-parse 已成功）；兜底为执行异常。
fn exec_failed_not_found() -> GitStatusError {
    GitStatusError::new(
        codes::EXEC_FAILED,
        "git status 阶段 git 不可用（rev-parse 已成功）".to_string(),
    )
}

fn truncate_stdout(mut stdout: Vec<u8>) -> Vec<u8> {
    if stdout.len() > constants::MAX_STDOUT_BYTES {
        stdout.truncate(constants::MAX_STDOUT_BYTES);
    }
    stdout
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_stdout_caps_length() {
        let big = vec![0u8; constants::MAX_STDOUT_BYTES + 10];
        assert_eq!(truncate_stdout(big).len(), constants::MAX_STDOUT_BYTES);
    }

    #[test]
    fn truncate_stdout_keeps_small() {
        assert_eq!(truncate_stdout(b"abc".to_vec()), b"abc".to_vec());
    }
}
