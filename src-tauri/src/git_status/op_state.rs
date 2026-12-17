//! 仓库进行中状态（Git 状态栏方案 §4.8.2）：合并中 / 有冲突 / 外部操作进行中。
//!
//! 只读：按 gitdir 里的标记文件判断（`MERGE_HEAD`、`rebase-merge/` 等），冲突列表来自
//! porcelain 的未合并条目。分支工作树的 gitdir 是 `.git/worktrees/<id>`，这些标记都是
//! 按工作树存放的，直接看 [`super::member_scope::resolve_git_dir`] 的结果即可。
//!
//! 写链（`git_ops`）据此拒绝在合并中执行切换 / 拉取 / 推送等操作。

use std::path::Path;

use serde::Serialize;
use specta::Type;

use super::constants as c;

/// 仓库当前的进行中状态。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitOperation {
    /// 没有进行中的操作。
    #[default]
    None,
    /// 存在 `MERGE_HEAD`（状态栏的合并、拉取合并，或终端里的 merge）。
    Merging,
    /// 有未合并条目但没有 `MERGE_HEAD`（恢复暂存冲突）。
    Conflicted,
    /// 终端或其它工具发起的 rebase / cherry-pick / revert / bisect；状态栏不写入。
    External,
}

/// 外部进行中操作的种类（`operation = external` 时有值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GitExternalOp {
    Rebase,
    CherryPick,
    Revert,
    Bisect,
}

/// 进行中状态 + 外部操作种类。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OpState {
    pub operation: GitOperation,
    pub external: Option<GitExternalOp>,
}

impl OpState {
    /// 合并中 / 有冲突 / 外部操作：状态栏的大部分写操作都要拒绝。
    pub fn in_progress(&self) -> bool {
        self.operation != GitOperation::None
    }
}

/// gitdir 里出现的外部操作标记（按优先级排列）。
fn external_marker(git_dir: &Path) -> Option<GitExternalOp> {
    let table: [(&[&str], GitExternalOp); 4] = [
        (c::REBASE_MARKERS, GitExternalOp::Rebase),
        (&[c::CHERRY_PICK_HEAD], GitExternalOp::CherryPick),
        (&[c::REVERT_HEAD], GitExternalOp::Revert),
        (&[c::BISECT_LOG], GitExternalOp::Bisect),
    ];
    table
        .iter()
        .find(|(names, _)| names.iter().any(|name| git_dir.join(name).exists()))
        .map(|(_, kind)| *kind)
}

/// 按 gitdir 标记与是否有未合并条目判断进行中状态。
pub fn detect(git_dir: Option<&Path>, has_conflicts: bool) -> OpState {
    let Some(git_dir) = git_dir else {
        return OpState::default();
    };
    if let Some(kind) = external_marker(git_dir) {
        return OpState {
            operation: GitOperation::External,
            external: Some(kind),
        };
    }
    let operation = if git_dir.join(c::MERGE_HEAD).exists() {
        GitOperation::Merging
    } else if has_conflicts {
        GitOperation::Conflicted
    } else {
        GitOperation::None
    };
    OpState {
        operation,
        external: None,
    }
}

/// 读成员根的 gitdir 后判断；没有独立 `.git` 时为 `none`。
pub fn detect_for_root(root: &Path, has_conflicts: bool) -> OpState {
    let git_dir = super::member_scope::resolve_git_dir(root).ok().flatten();
    detect(git_dir.as_deref(), has_conflicts)
}

/// `.git/MERGE_MSG` 的内容（完成合并时预填提交信息）；不存在时为 `None`。
pub fn merge_message(root: &Path) -> Option<String> {
    let git_dir = super::member_scope::resolve_git_dir(root).ok().flatten()?;
    let text = std::fs::read_to_string(git_dir.join(c::MERGE_MSG)).ok()?;
    let kept: Vec<&str> = text
        .lines()
        .filter(|line| !line.starts_with(c::COMMENT_PREFIX))
        .collect();
    let message = kept.join("\n").trim().to_string();
    (!message.is_empty()).then_some(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_dir_has_no_operation() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(detect(Some(dir.path()), false), OpState::default());
        assert_eq!(detect(None, true), OpState::default());
    }

    #[test]
    fn merge_head_means_merging_even_without_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(c::MERGE_HEAD), "abc").unwrap();
        assert_eq!(
            detect(Some(dir.path()), false).operation,
            GitOperation::Merging
        );
    }

    #[test]
    fn conflicts_without_merge_head_are_conflicted() {
        let dir = tempfile::tempdir().unwrap();
        let state = detect(Some(dir.path()), true);
        assert_eq!(state.operation, GitOperation::Conflicted);
        assert!(state.in_progress());
    }

    #[test]
    fn rebase_markers_win_over_merge_head() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(c::REBASE_MARKERS[0])).unwrap();
        std::fs::write(dir.path().join(c::MERGE_HEAD), "abc").unwrap();
        let state = detect(Some(dir.path()), true);
        assert_eq!(state.operation, GitOperation::External);
        assert_eq!(state.external, Some(GitExternalOp::Rebase));
    }

    #[test]
    fn cherry_pick_and_bisect_are_external() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(c::CHERRY_PICK_HEAD), "abc").unwrap();
        assert_eq!(
            detect(Some(dir.path()), false).external,
            Some(GitExternalOp::CherryPick)
        );
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join(c::BISECT_LOG), "log").unwrap();
        assert_eq!(
            detect(Some(other.path()), false).external,
            Some(GitExternalOp::Bisect)
        );
    }
}
