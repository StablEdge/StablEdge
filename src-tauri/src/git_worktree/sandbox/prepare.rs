//! 分到槽位之后：检出分支、记依赖指纹、登记作用域；失败时撤回。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::storage::db::subagent_branch::BranchRow;
use crate::storage::db::subagent_sandbox::{self as store, SlotRow};

use super::super::{ops, registry, WorktreeError, WorktreeOverlay, ERROR_GIT_FAILED};
use super::{
    branches, git, integration_pending, now_ms, queue, set_live, slot_dir, with_db,
    RECOVERED_MESSAGE,
};

#[derive(Debug, Serialize)]
pub struct SandboxAcquired {
    pub scope_id: String,
    pub branch: String,
    pub base: String,
    /// 主工作区有未提交改动：这些改动不在沙箱里。
    pub dirty: bool,
    pub slot: u32,
    /// 新建的槽位：没有被忽略的依赖目录，需要时先安装。
    pub fresh: bool,
    /// 复用的槽位上次检出后变化了的依赖文件：先重新安装再构建。
    pub deps_changed: Vec<String>,
    /// 派回了这个分支 held 的原槽位（返工）。
    pub reused: bool,
    /// 集成分支上等待解决的合并：宿主已重新发起，冲突标记留在这些文件里。
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub conflict_files: Vec<String>,
    /// 正在合进来的来源（任务分支短名或 `HEAD`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merging: Option<String>,
    /// 沙箱对应的目录（相对路径、终端默认目录都以它在槽位里的对应目录为根）。
    pub origin_root: PathBuf,
    /// 按仓库定位时对话的执行根目录：里面这个仓库之外的路径只读。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope_root: Option<PathBuf>,
}

/// 对话所在仓库与执行根目录。
pub(super) struct Origin {
    pub origin_root: PathBuf,
    pub repo_root: PathBuf,
    pub repo_key: String,
    pub prefix: PathBuf,
    pub base: String,
    pub dirty: bool,
    /// 比 `origin_root` 大的对话执行根目录（按仓库定位时）。
    pub scope_root: Option<PathBuf>,
    /// 非 git 项目的老调用：分配槽位时在池锁下重拍快照并落 ref（`pool::fresh_shadow_base`）。
    pub fresh_shadow: Option<super::shadow::Shadow>,
}

/// 槽位里要检出什么：老调用每次切一条新分支，主 Agent 建的分支直接检出。
pub(super) enum Target {
    Fresh,
    Branch(Box<BranchRow>),
}

pub(super) struct Claimed {
    pub row: SlotRow,
    pub fresh: bool,
    /// 分支 held 的原槽位：现场原样保留，不切分支、不清理。
    pub reused: bool,
}

async fn checkout(
    user_root: &Path,
    dir: &Path,
    origin: &Origin,
    target: &Target,
    branch: &str,
    claimed: &Claimed,
) -> Result<bool, WorktreeError> {
    if claimed.reused && dir.is_dir() {
        git::settle_leftovers(dir, RECOVERED_MESSAGE).await?;
        return Ok(false);
    }
    let fresh = claimed.fresh || !dir.is_dir();
    let start = match target {
        Target::Fresh => claimed.row.base.as_deref().unwrap_or(&origin.base),
        Target::Branch(_) => {
            // 对话删除等路径里槽位被直接置为空闲、仍检出着这个分支：先让它游离，git 才肯再检出。
            branches::detach_holder(user_root, &origin.repo_root, branch).await?;
            branch
        }
    };
    if fresh {
        // 目录丢了或残缺：连同 git 里的工作树记录一起清掉再建。
        ops::remove(&origin.repo_root, dir).await;
        if let Some(parent) = dir.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                WorktreeError::new(ERROR_GIT_FAILED, format!("创建沙箱目录失败: {e}"))
            })?;
        }
        git::add_detached(&origin.repo_root, dir, start).await?;
    } else {
        git::settle_leftovers(dir, RECOVERED_MESSAGE).await?;
        git::clean(dir).await?;
    }
    match target {
        // 影子仓库的分支在分配槽位时已经落了 ref：直接检出。
        Target::Fresh if origin.fresh_shadow.is_some() => git::switch_existing(dir, branch).await?,
        Target::Fresh => git::switch_create(dir, branch, start).await?,
        Target::Branch(_) => git::switch_existing(dir, branch).await?,
    }
    Ok(fresh)
}

pub(super) async fn prepare(
    user_root: &Path,
    origin: &Origin,
    thread_id: &str,
    target: &Target,
    claimed: Claimed,
) -> Result<SandboxAcquired, WorktreeError> {
    let row = &claimed.row;
    let dir = slot_dir(user_root, &row.repo_key, row.slot);
    let branch = row.branch.clone().unwrap_or_default();
    let base = row.base.clone().unwrap_or_default();
    let scope_id = row.scope_id.clone().unwrap_or_default();
    let project_root = dir.join(&origin.prefix);
    let prepared = async {
        let fresh = checkout(user_root, &dir, origin, target, &branch, &claimed).await?;
        let replay = match target {
            Target::Branch(branch_row) => {
                integration_pending::replay_pending(&dir, branch_row).await?
            }
            Target::Fresh => None,
        };
        let deps = git::dependency_state(&project_root).await?;
        Ok::<_, WorktreeError>((fresh, replay, deps))
    }
    .await;
    let (fresh, replay, deps) = match prepared {
        Ok(done) => done,
        Err(error) => {
            rollback(user_root, origin, &claimed, &dir, target).await;
            return Err(error);
        }
    };
    let deps_changed = if fresh {
        Vec::new()
    } else {
        git::changed_dependencies(&row.dep_state, &deps)
    };
    if let Err(error) = with_db(user_root, |conn| {
        store::set_dep_state(conn, &row.repo_key, row.slot, &deps)
    }) {
        tracing::warn!(%error, "sandbox dependency state not saved");
    }
    let overlay = WorktreeOverlay {
        parent_thread_id: thread_id.to_string(),
        origin_root: origin.origin_root.clone(),
        project_root,
        worktree_dir: dir,
        repo_root: origin.repo_root.clone(),
        branch: branch.clone(),
        base: base.clone(),
        session_thread_id: None,
    };
    registry()
        .lock()
        .expect("worktree registry poisoned")
        .insert(scope_id.clone(), Arc::new(overlay));
    super::set_scope_root(&scope_id, origin.scope_root.clone());
    let (merging, conflict_files) =
        replay.map_or((None, Vec::new()), |(name, files)| (Some(name), files));
    Ok(SandboxAcquired {
        scope_id,
        branch,
        base,
        dirty: origin.dirty,
        slot: row.slot,
        fresh,
        deps_changed,
        reused: claimed.reused,
        conflict_files,
        merging,
        origin_root: origin.origin_root.clone(),
        scope_root: origin.scope_root.clone(),
    })
}

/// 检出失败：新槽位整个撤掉；复用的槽位回到原状态（held 的仍 held，空闲的回到空闲）。
async fn rollback(
    user_root: &Path,
    origin: &Origin,
    claimed: &Claimed,
    dir: &Path,
    target: &Target,
) {
    let row = &claimed.row;
    if let Some(scope_id) = &row.scope_id {
        set_live(scope_id, false);
    }
    let result = if claimed.fresh {
        ops::remove(&origin.repo_root, dir).await;
        with_db(user_root, |conn| {
            store::delete(conn, &row.repo_key, row.slot)
        })
    } else if claimed.reused {
        with_db(user_root, |conn| {
            store::mark_held(conn, &row.repo_key, row.slot, now_ms())
        })
    } else {
        let _ = git::detach(dir).await;
        with_db(user_root, |conn| {
            store::mark_free(conn, &row.repo_key, row.slot, now_ms())
        })
    };
    // 只有老调用的分支是这次新切的；主 Agent 建的分支留着。
    if let (Target::Fresh, Some(branch)) = (target, &row.branch) {
        ops::delete_branch(&origin.repo_root, branch).await;
    }
    if let Err(error) = result {
        tracing::warn!(%error, "sandbox rollback not recorded");
    }
    queue::notify().notify_waiters();
}
