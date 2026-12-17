//! 无主影子仓库：启动与磁盘回收只统计，由用户在设置 › 存储里手动清理（2026-10-28 用户决定，
//! 不允许自动删除）。
//!
//! 两类候选，都要求该 `repo_key` 下没有槽位记录、没有分支记录、影子仓库里也没有挂着的槽位工作树：
//! - [`ShadowOrphanKind::FailedSnapshot`]：建沙箱失败遗留——没有任何 ref（从没快照成功过），
//!   记下的项目目录不是 git 仓库（或已不在）；
//! - [`ShadowOrphanKind::ProjectGone`]：记下的项目目录已经不在，有快照 ref 也算（项目都没了）。
//!
//! 清理时不信前端传来的列表：持有池锁与对象库锁重新判定一遍，删除前再校验目录形如
//! `worktrees/sandboxes/<key>/shadow.git`、且 `<key>` 与 `shadow.git` 都是真实目录（不是链接）。
//! 日志只写个数、字节数与类别，不写用户路径。

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::storage::db::{subagent_branch as branches, subagent_sandbox as store};

use super::super::{ops, WorktreeError};
use super::maintain::dir_size;
use super::shadow::{self, SHADOW_DIR};
use super::shadow_reclaim::{has_linked_worktrees, has_refs, remove_repo, HEAD_FILE};
use super::{pool_lock, sandboxes_root, with_db};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ShadowOrphanKind {
    /// 建沙箱失败遗留：没有任何 ref，项目不是 git 仓库。
    FailedSnapshot,
    /// 所属项目目录已不存在。
    ProjectGone,
}

impl ShadowOrphanKind {
    fn label(self) -> &'static str {
        match self {
            Self::FailedSnapshot => "orphan_failed_snapshot",
            Self::ProjectGone => "orphan_project_gone",
        }
    }
}

/// 一个可回收的影子仓库。只给 `repo_key`（项目路径的哈希前缀），不给本机路径。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ShadowOrphan {
    pub key: String,
    pub kind: ShadowOrphanKind,
    pub bytes: u64,
}

/// 设置页「可回收」：两类分别的个数与字节数。
#[derive(Debug, Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ShadowOrphans {
    pub failed_count: u32,
    pub failed_bytes: u64,
    pub gone_count: u32,
    pub gone_bytes: u64,
    pub items: Vec<ShadowOrphan>,
}

impl ShadowOrphans {
    pub fn total_bytes(&self) -> u64 {
        self.failed_bytes + self.gone_bytes
    }

    fn push(&mut self, item: ShadowOrphan) {
        match item.kind {
            ShadowOrphanKind::FailedSnapshot => {
                self.failed_count += 1;
                self.failed_bytes += item.bytes;
            }
            ShadowOrphanKind::ProjectGone => {
                self.gone_count += 1;
                self.gone_bytes += item.bytes;
            }
        }
        self.items.push(item);
    }
}

/// 手动清理的结果。
#[derive(Debug, Clone, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ShadowOrphansCleaned {
    pub removed: u32,
    pub freed_bytes: u64,
    /// 判定为候选、但没删掉的个数（被占用、权限不足、结构校验不过）。
    pub failed: u32,
}

/// 还在被引用的 `repo_key`：有槽位记录或分支记录的。
fn referenced_keys(user_root: &Path) -> Result<HashSet<String>, WorktreeError> {
    with_db(user_root, |conn| {
        let mut keys: HashSet<String> = store::list_all(conn)?
            .into_iter()
            .map(|row| row.repo_key)
            .collect();
        keys.extend(branches::repo_keys(conn)?);
        Ok(keys)
    })
}

/// `path` 本身是目录而不是符号链接 / 目录联接：删除不会穿到别处。
fn real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_dir())
}

async fn project_is_repo(project: &Path) -> bool {
    matches!(ops::toplevel(project).await, Ok(Some(_)))
}

/// 判定一个 `<key>/shadow.git` 属于哪类候选；不是候选时为 `None`（拿不准就不算）。
async fn classify(git_dir: &Path) -> Option<ShadowOrphanKind> {
    if has_linked_worktrees(git_dir) {
        return None;
    }
    if !git_dir.join(HEAD_FILE).is_file() {
        // `init` 都没做完的空壳：不是 git 目录，不跑 git（避免 git 向上找到别的仓库）。
        return Some(ShadowOrphanKind::FailedSnapshot);
    }
    // ref 读不出来（git 出错）时拿不准，不算候选。
    let no_refs = !has_refs(git_dir).await?;
    let project = shadow::project_of(git_dir).await;
    if project.as_deref().is_some_and(|project| !project.is_dir()) {
        return Some(if no_refs {
            ShadowOrphanKind::FailedSnapshot
        } else {
            ShadowOrphanKind::ProjectGone
        });
    }
    if !no_refs {
        return None;
    }
    let is_repo = match project {
        Some(project) => project_is_repo(&project).await,
        None => false,
    };
    (!is_repo).then_some(ShadowOrphanKind::FailedSnapshot)
}

/// 列出候选（带目录，只在宿主内部用）。
async fn candidates(
    user_root: &Path,
    referenced: &HashSet<String>,
) -> Vec<(PathBuf, ShadowOrphanKind)> {
    let root = sandboxes_root(user_root);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let key = entry.file_name().to_string_lossy().into_owned();
        let key_dir = entry.path();
        let git_dir = key_dir.join(SHADOW_DIR);
        if referenced.contains(&key) || !real_dir(&key_dir) || !real_dir(&git_dir) {
            continue;
        }
        if let Some(kind) = classify(&git_dir).await {
            found.push((git_dir, kind));
        }
    }
    found
}

fn key_of(git_dir: &Path) -> String {
    git_dir
        .parent()
        .and_then(Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// 统计可回收的无主影子仓库（不删）。
pub async fn scan(user_root: &Path) -> Result<ShadowOrphans, WorktreeError> {
    let referenced = referenced_keys(user_root)?;
    let found = candidates(user_root, &referenced).await;
    let sized = tokio::task::spawn_blocking(move || {
        found
            .into_iter()
            .map(|(dir, kind)| (key_of(&dir), kind, dir_size(&dir)))
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    let mut orphans = ShadowOrphans::default();
    for (key, kind, bytes) in sized {
        orphans.push(ShadowOrphan { key, kind, bytes });
    }
    Ok(orphans)
}

/// 启动后台阶段：只统计、记日志，不删。
pub(super) async fn report_on_startup(user_root: &Path) {
    match scan(user_root).await {
        Ok(found) if !found.items.is_empty() => tracing::info!(
            failed_count = found.failed_count,
            failed_bytes = found.failed_bytes,
            gone_count = found.gone_count,
            gone_bytes = found.gone_bytes,
            total_bytes = found.total_bytes(),
            "unreferenced shadow repositories found, waiting for manual cleanup"
        ),
        Ok(_) => {}
        Err(error) => tracing::warn!(%error, "unreferenced shadow scan skipped"),
    }
}

/// 用户确认后的清理：持有池锁与对象库锁（和建分支、分配槽位串行），重新判定后逐个删除。
pub async fn clean(user_root: &Path) -> Result<ShadowOrphansCleaned, WorktreeError> {
    let _pool = pool_lock().lock().await;
    let referenced = referenced_keys(user_root)?;
    let _objects = ops::object_write_lock().lock().await;
    let mut done = ShadowOrphansCleaned::default();
    for (git_dir, kind) in candidates(user_root, &referenced).await {
        match remove_repo(&git_dir, kind.label()) {
            Some(bytes) => {
                done.removed += 1;
                done.freed_bytes += bytes;
            }
            None => done.failed += 1,
        }
    }
    tracing::info!(
        removed = done.removed,
        freed_bytes = done.freed_bytes,
        failed = done.failed,
        "manual shadow repository cleanup"
    );
    Ok(done)
}
