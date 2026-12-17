//! 文件级 git 基线取数：返回某文件在所属**成员仓库** `HEAD` 的内容。
//!
//! 相对路径由宿主按成员根计算，git 子进程绑定 `GIT_DIR` + `GIT_WORK_TREE`，
//! 避免从文件父目录 `rev-parse` 时穿透到外层仓库。

use std::path::Path;

use super::error::GitStatusError;
use super::exec::{run_error, run_git_envs};
use super::member_scope::{member_git_env, relative_to_member};
use super::{constants, GitBaselineResponse};

/// 加载 `file` 在 `member_root` 仓库 HEAD 中的基线内容。
pub async fn load_baseline(
    file: &Path,
    member_root: &Path,
) -> Result<GitBaselineResponse, GitStatusError> {
    let Some(env) = member_git_env(member_root)? else {
        return Ok(GitBaselineResponse::absent());
    };
    let Some(relpath) = relative_to_member(file, member_root) else {
        return Ok(GitBaselineResponse::absent());
    };
    let envs = env.pairs();
    let object = format!("{}{relpath}", constants::HEAD_OBJECT_PREFIX);
    match run_git_envs(&[constants::ARG_SHOW, &object], member_root, &envs).await {
        Ok(out) if out.exit_code == Some(0) => {
            let content = String::from_utf8_lossy(&truncate(out.stdout)).to_string();
            Ok(GitBaselineResponse::found(content))
        }
        Ok(_) => Ok(GitBaselineResponse::absent()),
        Err(e) => match run_error("show", e) {
            Some(err) => Err(err),
            None => Ok(GitBaselineResponse::absent()),
        },
    }
}

fn truncate(mut stdout: Vec<u8>) -> Vec<u8> {
    if stdout.len() > constants::MAX_STDOUT_BYTES {
        stdout.truncate(constants::MAX_STDOUT_BYTES);
    }
    stdout
}
