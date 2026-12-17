//! 自动暂存的识别与恢复。
//!
//! 恢复按提交号定位（`stash@{n}` 会随新暂存移位）：先 `stash apply`，成功后再
//! `stash drop`；发生冲突时保留暂存并返回冲突文件，绝不丢失用户改动。

use serde::Serialize;
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::exec::DEFAULT_TIMEOUT;

use super::auth_env::RepoCtx;
use super::codes;
use super::constants::LOCAL_WRITE_TIMEOUT;
use super::sync_constants as sc;

/// 一条自动暂存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitStashEntry {
    /// 暂存提交号（稳定标识，用于恢复）。
    pub commit: String,
    /// 暂存时所在的分支。
    pub branch: String,
}

/// `git_stash_restore` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StashRestoreResponse {
    /// 是否已完整恢复并删除暂存。
    pub restored: bool,
    /// 恢复产生冲突的文件（绝对路径）；有冲突时暂存保留。
    pub conflicts: Vec<String>,
}

struct StashLine {
    reference: String,
    commit: String,
    subject: String,
}

async fn list_stashes(ctx: &RepoCtx) -> Vec<StashLine> {
    let args = [sc::ARG_STASH, sc::ARG_LIST, sc::STASH_LIST_FORMAT];
    let Ok(out) = ctx
        .run(&args, DEFAULT_TIMEOUT, codes::STASH_FAILED, sc::ARG_STASH)
        .await
    else {
        return Vec::new();
    };
    if out.exit_code != Some(0) {
        return Vec::new();
    }
    parse_stash_list(&String::from_utf8_lossy(&out.stdout))
}

fn parse_stash_list(text: &str) -> Vec<StashLine> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split('\0');
            Some(StashLine {
                reference: fields.next()?.to_string(),
                commit: fields.next()?.to_string(),
                subject: fields.next().unwrap_or_default().to_string(),
            })
        })
        .collect()
}

/// 从主题 `On <branch>: stabledge: auto-stash on <branch>` 中取出原分支。
fn auto_stash_branch(subject: &str) -> Option<&str> {
    let index = subject.find(sc::AUTO_STASH_PREFIX)?;
    let branch = subject[index + sc::AUTO_STASH_PREFIX.len()..].trim();
    (!branch.is_empty()).then_some(branch)
}

/// 最近一条属于 `branch` 的自动暂存。
pub(super) async fn find_auto_stash(ctx: &RepoCtx, branch: &str) -> Option<GitStashEntry> {
    list_stashes(ctx).await.into_iter().find_map(|line| {
        (auto_stash_branch(&line.subject)? == branch).then(|| GitStashEntry {
            commit: line.commit,
            branch: branch.to_string(),
        })
    })
}

pub(super) async fn restore_stash(
    ctx: &RepoCtx,
    commit: &str,
) -> Result<StashRestoreResponse, GitStatusError> {
    let reference = stash_ref_for(ctx, commit).await?;
    let apply = [sc::ARG_STASH, sc::ARG_APPLY, reference.as_str()];
    let out = ctx
        .run(
            &apply,
            LOCAL_WRITE_TIMEOUT,
            codes::STASH_FAILED,
            sc::ARG_STASH,
        )
        .await?;
    if out.exit_code != Some(0) {
        let conflicts = super::sync::unmerged_files(ctx).await;
        if conflicts.is_empty() {
            return Err(super::auth_env::classify_failure(
                &out,
                codes::STASH_FAILED,
                sc::ARG_STASH,
            ));
        }
        return Ok(StashRestoreResponse {
            restored: false,
            conflicts,
        });
    }
    // apply 期间索引可能移位：按提交号重新定位后再删除。
    drop_stash(ctx, commit).await?;
    Ok(StashRestoreResponse {
        restored: true,
        conflicts: Vec::new(),
    })
}

/// `git_stash_drop` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StashDropResponse {
    pub dropped: bool,
}

/// 按提交号删除一条暂存（恢复暂存冲突解决后由用户确认删除，§4.8.2）。
pub(super) async fn drop_stash(
    ctx: &RepoCtx,
    commit: &str,
) -> Result<StashDropResponse, GitStatusError> {
    let reference = stash_ref_for(ctx, commit).await?;
    let drop = [sc::ARG_STASH, sc::ARG_DROP, reference.as_str()];
    ctx.run_ok(
        &drop,
        LOCAL_WRITE_TIMEOUT,
        codes::STASH_FAILED,
        sc::ARG_STASH,
    )
    .await?;
    Ok(StashDropResponse { dropped: true })
}

async fn stash_ref_for(ctx: &RepoCtx, commit: &str) -> Result<String, GitStatusError> {
    list_stashes(ctx)
        .await
        .into_iter()
        .find(|line| line.commit == commit)
        .map(|line| line.reference)
        .ok_or_else(|| GitStatusError::new(codes::STASH_FAILED, "暂存已不存在".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_auto_stash_branch() {
        assert_eq!(
            auto_stash_branch("On feature/login: stabledge: auto-stash on feature/login"),
            Some("feature/login")
        );
        assert_eq!(auto_stash_branch("WIP on main: abc msg"), None);
    }

    #[test]
    fn parses_stash_list_fields() {
        let lines = parse_stash_list("stash@{0}\0abc123\0On main: stabledge: auto-stash on main\n");
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].reference, "stash@{0}");
        assert_eq!(lines[0].commit, "abc123");
    }
}
