//! 主 Agent 建的子代理分支：建、列、删，以及对话删除后的清理（§2.4.2）。
//!
//! 分支名加前缀 `stabledge/<对话短 id>/`，建分支时就在仓库里落 ref（还不占槽位）；记录在
//! [`crate::storage::db::subagent_branch`]。对话之间互不可见：任务分支按 `(thread_id, name)` 查，
//! 集成分支按 `(thread_id, repo_key)` 查（一个对话可以在多个仓库各有一条）。

use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
use specta::Type;

use crate::storage::db::subagent_branch::{
    self as branches, BranchRow, INTEGRATION_NAME, KIND_INTEGRATION, KIND_TASK, STATE_OPEN,
};
use crate::storage::db::subagent_sandbox::{self as slots, STATE_BUSY, STATE_HELD};

use super::super::{ops, under_root, WorktreeError, BRANCH_PREFIX, ERROR_GIT_FAILED};
use super::release::summary;
use super::shadow::{self, ShadowSnapshot};
use super::{
    git, now_ms, pool_lock, queue, repo_key, sandboxes_root, shadow_flow, with_db,
    ERROR_BRANCH_BUSY, ERROR_BRANCH_EXISTS,
};

const THREAD_SHORT_LEN: usize = 10;
const NAME_MAX_CHARS: usize = 64;
const INCLUDE_UNCOMMITTED_MESSAGE: &str = "stabledge: 带入主工作区未提交的改动";

#[derive(Debug, Serialize, Type)]
pub struct BranchCreated {
    pub name: String,
    pub branch: String,
    pub base_commit: String,
    pub base_branch: Option<String>,
    pub base_root: String,
    /// 执行根目录有未提交改动且没有带进分支。
    pub base_dirty: bool,
    /// `base_dirty` 时的改动文件；`include_uncommitted` 时为带进分支的文件。
    pub dirty_files: Vec<String>,
    pub included_uncommitted: bool,
    /// 非 git 项目：这次拍的影子仓库快照（分支从它切出）。
    pub shadow: Option<ShadowSnapshot>,
}

#[derive(Debug, Serialize, Type)]
pub struct BranchView {
    pub name: String,
    pub branch: String,
    pub kind: String,
    /// 分支所在仓库的池键：同一对话的分支按它分组，集成分支每个仓库一条。
    pub repo_key: String,
    pub state: String,
    /// 检出它的槽位状态：busy / held；没占槽位为 `None`。
    pub slot_state: Option<String>,
    pub base_commit: String,
    pub base_branch: Option<String>,
    pub base_root: String,
    pub commits: u32,
    pub diff_stat: String,
    /// 集成分支上等子代理解决冲突的那次合并的来源。
    pub pending_merge: Option<String>,
    /// 非 git 项目的分支（在影子仓库里）：只能应用，不能提交。
    pub shadow: bool,
}

#[derive(Debug, Serialize, Type)]
pub struct BranchList {
    pub branches: Vec<BranchView>,
}

#[derive(Debug, Serialize, Type)]
pub struct BranchDeleted {
    pub name: String,
    pub branch: String,
}

/// 对话短 id：同一对话的分支都在 `stabledge/<短 id>/` 下，和用户分支、其他对话分开。
pub fn thread_short(thread_id: &str) -> String {
    format!("{:x}", Sha256::digest(thread_id.as_bytes()))[..THREAD_SHORT_LEN].to_string()
}

pub fn full_name(thread_id: &str, name: &str) -> String {
    format!("{BRANCH_PREFIX}{}/{name}", thread_short(thread_id))
}

fn invalid(message: impl Into<String>) -> WorktreeError {
    WorktreeError::new(super::super::ERROR_UNAVAILABLE, message)
}

fn validate_name(name: &str) -> Result<(), WorktreeError> {
    let ok_chars = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'));
    let bad = name.is_empty()
        || name.chars().count() > NAME_MAX_CHARS
        || !ok_chars
        || name.starts_with(['-', '/', '.'])
        || name.ends_with(['/', '.'])
        || name.contains("..")
        || name.contains("//")
        || name.ends_with(".lock");
    if bad {
        return Err(invalid(format!(
            "分支名 `{name}` 不合法：只用字母、数字、`-`、`_`、`.`、`/`，不超过 {NAME_MAX_CHARS} 个字符"
        )));
    }
    if name == INTEGRATION_NAME {
        return Err(invalid(format!(
            "`{INTEGRATION_NAME}` 是集成分支的保留名，第一次 branch_merge 时自动创建"
        )));
    }
    Ok(())
}

pub(super) use super::branch_lookup::{find, find_in, integration_to_apply, unknown};

/// 把执行根目录的未提交改动（已跟踪文件）做成 `head` 上的一个提交，不动用户的工作区和暂存区。
async fn snapshot_uncommitted(
    origin_root: &Path,
    head: &str,
) -> Result<Option<String>, WorktreeError> {
    let stash = ops::run_ok(&["stash", "create"], origin_root).await?;
    if stash.is_empty() {
        return Ok(None);
    }
    let tree = format!("{stash}^{{tree}}");
    let out = ops::run_as_agent(
        &[
            "commit-tree",
            &tree,
            "-p",
            head,
            "-m",
            INCLUDE_UNCOMMITTED_MESSAGE,
        ],
        origin_root,
    )
    .await?;
    let commit = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.exit_code != Some(0) || commit.is_empty() {
        return Err(WorktreeError::new(
            ERROR_GIT_FAILED,
            "无法把未提交的改动做成提交",
        ));
    }
    Ok(Some(commit))
}

/// 记录分支并在仓库里落 ref。`base` 为空或 `HEAD` 时取执行根目录的 HEAD，也可以是任意本地分支或提交。
/// 非 git 项目先刷新影子仓库快照（`excludes` 是设置里补充的排除规则），分支从快照切出。
pub async fn create(
    user_root: &Path,
    thread_id: &str,
    origin_root: &Path,
    name: &str,
    base: Option<&str>,
    include_uncommitted: bool,
    excludes: Option<&[String]>,
) -> Result<BranchCreated, WorktreeError> {
    let name = name.trim();
    validate_name(name)?;
    if let Some(shadow) = shadow::locate(user_root, origin_root).await? {
        let request = shadow_flow::CreateRequest {
            thread_id,
            origin_root,
            name,
            base,
            excludes,
        };
        return shadow_flow::create(user_root, &shadow, request).await;
    }
    let repo_root = ops::main_root(origin_root)
        .await?
        .ok_or_else(|| invalid(ops::NOT_A_REPO_MESSAGE))?;
    let base = base
        .map(str::trim)
        .filter(|b| !b.is_empty() && *b != "HEAD");
    let head = ops::head(origin_root)
        .await?
        .ok_or_else(|| invalid("仓库还没有任何提交"))?;
    let base_commit = match base {
        Some(rev) => git::commit_of(origin_root, rev)
            .await?
            .ok_or_else(|| invalid(format!("找不到起点 `{rev}`")))?,
        None => head.clone(),
    };
    let dirty_files = git::dirty_paths(origin_root).await?;
    let include = include_uncommitted && base.is_none() && !dirty_files.is_empty();
    let start = if include {
        snapshot_uncommitted(origin_root, &head)
            .await?
            .unwrap_or_else(|| base_commit.clone())
    } else {
        base_commit.clone()
    };
    let branch = full_name(thread_id, name);
    let now = now_ms();
    let row = BranchRow {
        thread_id: thread_id.to_string(),
        name: name.to_string(),
        branch: branch.clone(),
        kind: KIND_TASK.to_string(),
        repo_key: repo_key(&repo_root),
        repo_root: repo_root.to_string_lossy().into_owned(),
        base_root: origin_root.to_string_lossy().into_owned(),
        base_branch: git::current_branch(origin_root).await?,
        base_commit: base_commit.clone(),
        state: STATE_OPEN.to_string(),
        pending: None,
        created_at_ms: now,
        updated_at_ms: now,
    };
    record(user_root, &row, &start).await?;
    Ok(BranchCreated {
        name: row.name,
        branch,
        base_commit,
        base_branch: row.base_branch,
        base_root: row.base_root,
        base_dirty: !dirty_files.is_empty() && !include,
        dirty_files,
        included_uncommitted: include,
        shadow: None,
    })
}

/// 记下分支并把 ref 指到 `start`；重名返回 `branch_exists`。
pub(super) async fn record(
    user_root: &Path,
    row: &BranchRow,
    start: &str,
) -> Result<(), WorktreeError> {
    if !with_db(user_root, |conn| branches::insert(conn, row))? {
        return Err(WorktreeError::new(
            ERROR_BRANCH_EXISTS,
            format!(
                "本对话已有分支 `{}`：换个名字，或先 branch_delete",
                row.name
            ),
        ));
    }
    // ref 可能是上次删对话没清干净的残留：命名空间是本对话独占的，直接覆盖。
    let repo_root = Path::new(&row.repo_root);
    if let Err(error) = ops::run_ok(&["branch", "-f", &row.branch, start], repo_root).await {
        let _ = with_db(user_root, |conn| branches::delete(conn, row.key()));
        return Err(error);
    }
    Ok(())
}

/// 记录集成分支（第一次合并时从任务分支的起点建出）。
pub(super) async fn create_integration(
    user_root: &Path,
    task: &BranchRow,
) -> Result<BranchRow, WorktreeError> {
    let now = now_ms();
    let row = BranchRow {
        name: INTEGRATION_NAME.to_string(),
        branch: full_name(&task.thread_id, INTEGRATION_NAME),
        kind: KIND_INTEGRATION.to_string(),
        state: STATE_OPEN.to_string(),
        pending: None,
        created_at_ms: now,
        updated_at_ms: now,
        ..task.clone()
    };
    let repo_root = PathBuf::from(&row.repo_root);
    detach_holder(user_root, &repo_root, &row.branch).await?;
    ops::run_ok(&["branch", "-f", &row.branch, &row.base_commit], &repo_root).await?;
    with_db(user_root, |conn| {
        branches::delete(conn, row.key())?;
        branches::insert(conn, &row)
    })?;
    Ok(row)
}

/// 本对话的分支、所在槽位与相对起点的改动概况。
pub async fn list(user_root: &Path, thread_id: &str) -> Result<BranchList, WorktreeError> {
    let rows = with_db(user_root, |conn| branches::list_thread(conn, thread_id))?;
    let mut views = Vec::with_capacity(rows.len());
    for row in rows {
        let slot_state = with_db(user_root, |conn| slots::list_repo(conn, &row.repo_key))?
            .into_iter()
            .find(|slot| slot.branch.as_deref() == Some(row.branch.as_str()))
            .map(|slot| slot.state)
            .filter(|state| state == STATE_BUSY || state == STATE_HELD);
        let (commits, diff_stat) =
            summary(Path::new(&row.repo_root), &row.base_commit, &row.branch)
                .await
                .unwrap_or_default();
        views.push(BranchView {
            pending_merge: row.pending.as_ref().map(|p| p.name.clone()),
            shadow: shadow::is_shadow(Path::new(&row.repo_root)),
            name: row.name,
            branch: row.branch,
            kind: row.kind,
            repo_key: row.repo_key,
            state: row.state,
            slot_state,
            base_commit: row.base_commit,
            base_branch: row.base_branch,
            base_root: row.base_root,
            commits,
            diff_stat,
        });
    }
    Ok(BranchList { branches: views })
}

/// 检出 `branch` 的沙箱槽位游离 HEAD，git 才允许删除或重置它。用户自己的工作树不动。
pub(super) async fn detach_holder(
    user_root: &Path,
    repo_root: &Path,
    branch: &str,
) -> Result<(), WorktreeError> {
    let Some(dir) = git::worktree_holding(repo_root, branch).await? else {
        return Ok(());
    };
    // git 报的是 realpath（macOS 的 `/var` → `/private/var`），见 `under_root`。
    if !under_root(&dir, &sandboxes_root(user_root)) {
        return Err(WorktreeError::new(
            ERROR_BRANCH_BUSY,
            format!("分支 {branch} 正被工作树 {} 检出", dir.display()),
        ));
    }
    git::settle_leftovers(&dir, super::RECOVERED_MESSAGE).await?;
    git::detach(&dir).await?;
    git::clean(&dir).await
}

/// 归还 `row` 分支 held 的槽位（合并后、丢弃时）。分支正被子代理改着时返回 `branch_busy`。
pub(super) async fn free_slot(user_root: &Path, row: &BranchRow) -> Result<(), WorktreeError> {
    let _guard = pool_lock().lock().await;
    let held = with_db(user_root, |conn| slots::list_repo(conn, &row.repo_key))?
        .into_iter()
        .find(|slot| slot.branch.as_deref() == Some(row.branch.as_str()));
    if let Some(slot) = &held {
        if slot.state == STATE_BUSY {
            return Err(WorktreeError::new(
                ERROR_BRANCH_BUSY,
                format!("分支 `{}` 上还有子代理在改，等它结束再操作", row.name),
            ));
        }
    }
    detach_holder(user_root, Path::new(&row.repo_root), &row.branch).await?;
    if let Some(slot) = held.filter(|slot| slot.state == STATE_HELD) {
        with_db(user_root, |conn| {
            slots::mark_free(conn, &slot.repo_key, slot.slot, now_ms())
        })?;
        queue::notify().notify_waiters();
    }
    Ok(())
}

/// 删除分支、归还槽位、删记录。删集成分支且本对话有多条时要给 `repo_key`。
pub async fn delete(
    user_root: &Path,
    thread_id: &str,
    name: &str,
    repo_key: Option<&str>,
) -> Result<BranchDeleted, WorktreeError> {
    let row = find_in(user_root, thread_id, name.trim(), repo_key, None)?;
    free_slot(user_root, &row).await?;
    ops::delete_branch(Path::new(&row.repo_root), &row.branch).await;
    with_db(user_root, |conn| branches::delete(conn, row.key()))?;
    Ok(BranchDeleted {
        name: row.name,
        branch: row.branch,
    })
}

/// 对话删除后：删掉它的分支与集成分支、归还槽位。启动回收与删对话之后各跑一次。
pub async fn purge_orphans(user_root: &Path) -> usize {
    let rows = match with_db(user_root, branches::orphans) {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(%error, "sandbox branch purge skipped");
            return 0;
        }
    };
    let mut purged = 0;
    for row in rows {
        let repo_root = PathBuf::from(&row.repo_root);
        if repo_root.is_dir() {
            if let Err(error) = free_slot(user_root, &row).await {
                tracing::warn!(%error, branch = row.branch, "orphan branch slot not freed");
                continue;
            }
            ops::delete_branch(&repo_root, &row.branch).await;
        }
        if with_db(user_root, |conn| branches::delete(conn, row.key())).is_ok() {
            purged += 1;
        }
    }
    purged
}
