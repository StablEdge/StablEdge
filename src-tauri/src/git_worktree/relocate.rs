//! 项目重定位（0.4.7，接口-A §5.2）：工作树记录里的项目根 / 仓库根跟着换前缀，并修 git 元数据。
//!
//! - 磁盘记录：`worktrees/*.json`（子代理与会话 Fork）与 `worktrees/branches/*.json`（分支工作树）的
//!   `origin_root` / `project_root` / `repo_root`，落在旧根下的换到新根下；
//! - 内存：子代理登记表、会话登记表、分支工作树登记表里对应的条目一起换；
//! - git：主仓库搬走后，工作树里 `.git` 文件指向旧仓库，在新仓库里跑 `git worktree repair <目录…>`
//!   （走 [`super::ops`] 的共享运行器，隐藏窗口）。
//!
//! 幂等：已换过的值不再匹配旧根。要修的工作树按「仓库根落在新根下」收集，所以上次改完记录、
//! 没来得及 repair 就中断的，重跑时照样会修。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::security::path_norm::{external_string, rebase_under};

use super::records::{read_records, write_meta};
use super::session::sessions;
use super::user_branch::{self, UserBranchWorktree};
use super::{ops, registry, WorktreeOverlay};

/// 一次记录改写的结果。
#[derive(Debug, Default)]
pub struct RelocatedWorktrees {
    /// 改了的记录文件数（子代理 / 会话 + 分支工作树）。
    pub rewritten: u64,
    /// 仓库根（新）→ 要 repair 的工作树目录。
    pub repair: BTreeMap<PathBuf, Vec<PathBuf>>,
    pub warnings: Vec<String>,
}

/// 把 overlay 里落在旧根下的三个根换到新根下；一个都没换返回 `None`。
fn rebased(overlay: &WorktreeOverlay, old_root: &Path, new_root: &Path) -> Option<WorktreeOverlay> {
    let swap = |path: &Path| rebase_under(path, old_root, new_root);
    let (origin, project, repo) = (
        swap(&overlay.origin_root),
        swap(&overlay.project_root),
        swap(&overlay.repo_root),
    );
    if origin.is_none() && project.is_none() && repo.is_none() {
        return None;
    }
    Some(WorktreeOverlay {
        origin_root: origin.unwrap_or_else(|| overlay.origin_root.clone()),
        project_root: project.unwrap_or_else(|| overlay.project_root.clone()),
        repo_root: repo.unwrap_or_else(|| overlay.repo_root.clone()),
        ..overlay.clone()
    })
}

/// 内存登记表（id → overlay）里落在旧根下的条目原地换掉。
fn rebase_map(
    map: &mut std::collections::HashMap<String, Arc<WorktreeOverlay>>,
    old_root: &Path,
    new_root: &Path,
) {
    for overlay in map.values_mut() {
        if let Some(next) = rebased(overlay, old_root, new_root) {
            *overlay = Arc::new(next);
        }
    }
}

fn note_repair(found: &mut RelocatedWorktrees, overlay: &WorktreeOverlay, new_root: &Path) {
    let under_new = rebase_under(&overlay.repo_root, new_root, new_root).is_some();
    if !under_new || !overlay.worktree_dir.is_dir() {
        return;
    }
    let dirs = found.repair.entry(overlay.repo_root.clone()).or_default();
    if !dirs.contains(&overlay.worktree_dir) {
        dirs.push(overlay.worktree_dir.clone());
    }
}

/// 分支工作树的记录文件（读不出的跳过，与 `user_branch::hydrate` 同口径）。
fn branch_records(user_root: &Path) -> Vec<(PathBuf, UserBranchWorktree)> {
    let Ok(entries) = std::fs::read_dir(user_branch::records_dir(user_root)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|e| e.to_str()) == Some(user_branch::RECORD_EXT))
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok()?;
            let record = serde_json::from_str::<UserBranchWorktree>(&text).ok()?;
            Some((path, record))
        })
        .collect()
}

/// 改写这个账号下全部工作树记录与内存登记表；返回改了几条和要 repair 的目录。
pub fn relocate_records(user_root: &Path, old_root: &Path, new_root: &Path) -> RelocatedWorktrees {
    let mut found = RelocatedWorktrees::default();
    for (id, overlay) in read_records(user_root) {
        let current = match rebased(&overlay, old_root, new_root) {
            Some(next) => match write_meta(user_root, &id, &next) {
                Ok(()) => {
                    found.rewritten += 1;
                    next
                }
                Err(error) => {
                    found
                        .warnings
                        .push(format!("worktree record {id}: {error}"));
                    continue;
                }
            },
            None => overlay,
        };
        note_repair(&mut found, &current, new_root);
    }
    for (path, record) in branch_records(user_root) {
        let current = match rebased(&record.overlay, old_root, new_root) {
            Some(next) => {
                let updated = UserBranchWorktree {
                    overlay: next,
                    ..record
                };
                if let Err(error) = user_branch::persist(user_root, &updated) {
                    found
                        .warnings
                        .push(format!("branch worktree {}: {error}", path.display()));
                    continue;
                }
                found.rewritten += 1;
                updated
            }
            None => record,
        };
        note_repair(&mut found, &current.overlay, new_root);
    }
    rebase_map(
        &mut registry().lock().expect("worktree registry poisoned"),
        old_root,
        new_root,
    );
    rebase_map(
        &mut sessions().lock().expect("worktree sessions poisoned"),
        old_root,
        new_root,
    );
    for record in user_branch::lock().values_mut() {
        if let Some(next) = rebased(&record.overlay, old_root, new_root) {
            record.overlay = next;
        }
    }
    found
}

/// 在（新）仓库里修复这些工作树与主仓库的互指（`git worktree repair <目录…>`）。
pub async fn repair_worktrees(repo_root: &Path, dirs: &[PathBuf]) -> Result<(), String> {
    if dirs.is_empty() {
        return Ok(());
    }
    let texts: Vec<String> = dirs.iter().map(|dir| external_string(dir)).collect();
    let mut args = vec!["worktree", "repair"];
    args.extend(texts.iter().map(String::as_str));
    ops::run_ok(&args, repo_root)
        .await
        .map(drop)
        .map_err(|error| format!("git worktree repair in {}: {error}", repo_root.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn overlay(root: &Path, worktree_dir: &Path) -> WorktreeOverlay {
        WorktreeOverlay {
            parent_thread_id: "parent".into(),
            origin_root: root.to_path_buf(),
            project_root: worktree_dir.to_path_buf(),
            worktree_dir: worktree_dir.to_path_buf(),
            repo_root: root.to_path_buf(),
            branch: "stabledge/x".into(),
            base: "abc".into(),
            session_thread_id: Some("relocate-test-thread".into()),
        }
    }

    #[test]
    fn records_and_sessions_follow_the_new_root_once() {
        let user_root = tempfile::tempdir().unwrap();
        let old = user_root.path().join("old-project");
        let new = user_root.path().join("new-project");
        let worktree_dir = super::super::records::worktrees_root(user_root.path()).join("wt1");
        std::fs::create_dir_all(&worktree_dir).unwrap();
        let record = overlay(&old, &worktree_dir);
        write_meta(user_root.path(), "wt1", &record).unwrap();
        super::super::set_session_for_test("relocate-test-thread", Some(record));

        let found = relocate_records(user_root.path(), &old, &new);
        assert!(found.warnings.is_empty(), "{:?}", found.warnings);
        assert_eq!(found.rewritten, 1);
        assert_eq!(found.repair.get(&new), Some(&vec![worktree_dir.clone()]));
        let (_, saved) = read_records(user_root.path()).pop().unwrap();
        assert_eq!(saved.origin_root, new);
        assert_eq!(saved.repo_root, new);
        assert_eq!(
            saved.project_root, worktree_dir,
            "工作树里的目录不在旧根下，不动"
        );
        let live = super::super::session("relocate-test-thread").unwrap();
        assert_eq!(live.origin_root, new);

        let again = relocate_records(user_root.path(), &old, &new);
        assert_eq!(again.rewritten, 0, "幂等");
        assert_eq!(
            again.repair.get(&new),
            Some(&vec![worktree_dir]),
            "仍会补 repair"
        );
        super::super::set_session_for_test("relocate-test-thread", None);
    }
}
