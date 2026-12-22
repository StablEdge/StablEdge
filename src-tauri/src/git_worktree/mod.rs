//! 可操作子代理的隔离工作树。
//!
//! 派发时在 `<user_root>/worktrees/<id>` 上 `git worktree add` 一份从 HEAD 切出的
//! 工作树，并登记一个虚拟 thread id（[`SCOPE_PREFIX`] + id）。Security Gateway 按
//! thread 解析作用域时，这个 id 解析为以工作树为根的单项目
//! （[`crate::security::thread_scope`]），绝对路径里落在原项目根下的部分改写到
//! 工作树（[`rebase_into_worktree`]），所以子代理照常写路径就落在工作树里。
//! 结束时把改动提交到工作树分支并移除目录，分支留给主 Agent 合并（`lifecycle.rs`）。
//!
//! 登记表只在进程内：Host 重启时 sidecar 一并重启，跑到一半的子代理不会续上；
//! 磁盘上的遗留由 [`recover_leftovers`] 在启动时提交并回收，改动不丢（`records.rs`）。
//!
//! 会话 Fork 也能放进工作树（`session.rs`）：按真实 thread id 登记，对话的作用域
//! （系统提示里的项目路径）不变，只有执行——相对路径、改写到工作树的绝对路径、shell
//! 的工作目录——落进工作树。它跟着对话长期存在，直到用户结束工作树或删除对话。
//!
//! 分支工作树（`user_branch.rs`）检出用户自己的分支，供同一项目多窗口并行在不同分支上；
//! 宿主绝不自动提交，关闭时有改动直接拒绝。
//!
//! 沙箱池（`sandbox/`）给 `isolated=true` 的 operator 分配可复用的工作树槽位，沿用本模块的
//! 登记表与作用域 id；槽位只经 `/secure/sandbox/release` 归还，不走 [`finish`]。

mod lifecycle;
pub(crate) mod long_paths;
mod ops;
mod records;
mod relocate;
pub mod sandbox;
mod session;
#[cfg(test)]
mod tests;
mod user_branch;

use lifecycle::{build, finish_message, hand_over_edits, overlay_id, settle, thread_tag};
pub use lifecycle::{create, finish};
pub use ops::BranchSource;
pub use records::recover_leftovers;
use records::{read_records, worktrees_root, write_meta};
pub use relocate::{relocate_records, repair_worktrees};
#[cfg(test)]
pub(crate) use session::set_session_for_test;
pub use session::{
    create_session, discard_session, finish_session, hydrate_sessions, session, session_list,
    session_roots_within,
};
#[cfg(test)]
use session::{is_live_session, sessions};
pub use user_branch::{
    bind_thread, close_user_branch, is_user_branch_thread, list_user_branches, open_user_branch,
    unbind_thread, user_branch, UserBranchWorktree, ERROR_BRANCH_IN_USE, ERROR_DIRTY,
};

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::security::path_norm::strip_unc_prefix;

/// 工作树作用域 id 的前缀。不含 `:`：下游会拿 thread id 拼目录名。
pub const SCOPE_PREFIX: &str = "worktree-";
const BRANCH_PREFIX: &str = "stabledge/";
const META_EXT: &str = "json";
const ID_LEN: usize = 12;
const THREAD_TAG_LEN: usize = 8;
const DIFF_STAT_MAX_CHARS: usize = 4_000;
const FINISH_MESSAGE_MAX_CHARS: usize = 200;
const RECOVERED_MESSAGE: &str = "stabledge: 回收中断的子代理工作树";

pub const ERROR_UNAVAILABLE: &str = "WORKTREE_UNAVAILABLE";
pub const ERROR_GIT_FAILED: &str = "WORKTREE_GIT_FAILED";
pub const ERROR_NOT_FOUND: &str = "WORKTREE_NOT_FOUND";

#[derive(Debug)]
pub struct WorktreeError {
    pub code: &'static str,
    pub message: String,
}

impl WorktreeError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self::new(ERROR_UNAVAILABLE, message)
    }
}

impl std::fmt::Display for WorktreeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

/// 一份进行中的工作树。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeOverlay {
    pub parent_thread_id: String,
    /// 对话绑定的项目根。
    pub origin_root: PathBuf,
    /// 工作树里与 `origin_root` 对应的目录（项目是仓库子目录时不等于工作树根）。
    pub project_root: PathBuf,
    pub worktree_dir: PathBuf,
    pub repo_root: PathBuf,
    pub branch: String,
    pub base: String,
    /// 会话级工作树所属的对话；子代理工作树为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_thread_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct WorktreeCreated {
    pub scope_id: String,
    pub branch: String,
    pub base: String,
    /// 主工作区有未提交改动：这些改动不在工作树里。
    pub dirty: bool,
}

#[derive(Debug, Serialize)]
pub struct WorktreeFinished {
    pub branch: String,
    pub base: String,
    pub commits: u32,
    pub diff_stat: String,
    /// false 时分支已删除：子代理没有留下任何改动。
    pub changed: bool,
}

type Registry = Mutex<HashMap<String, Arc<WorktreeOverlay>>>;

fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

/// 子代理工作树作用域 id 对应的工作树；其它 id 返回 `None`。
pub fn subagent_overlay(scope_id: &str) -> Option<Arc<WorktreeOverlay>> {
    if !scope_id.starts_with(SCOPE_PREFIX) {
        return None;
    }
    registry()
        .lock()
        .expect("worktree registry poisoned")
        .get(scope_id)
        .cloned()
}

/// 进行中的子代理工作树（作用域 id → 工作树）。
pub fn subagent_overlays() -> Vec<(String, Arc<WorktreeOverlay>)> {
    registry()
        .lock()
        .expect("worktree registry poisoned")
        .iter()
        .map(|(id, overlay)| (id.clone(), Arc::clone(overlay)))
        .collect()
}

/// 执行落在哪份工作树：子代理作用域 id 或在工作树里的对话。
pub fn overlay(id: &str) -> Option<Arc<WorktreeOverlay>> {
    if id.starts_with(SCOPE_PREFIX) {
        subagent_overlay(id)
    } else {
        session(id)
    }
}

/// 把落在原项目根下的绝对路径改写到工作树；其余路径返回 `None`（原样处理）。
pub fn rebase_into_worktree(overlay: &WorktreeOverlay, path: &Path) -> Option<PathBuf> {
    let rest = strip_root(path, &overlay.origin_root)?;
    Some(overlay.project_root.join(rest))
}

/// [`rebase_into_worktree`] 的反向：把工作树里的路径改写回原项目根；其余路径返回 `None`。
pub fn rebase_out_of_worktree(overlay: &WorktreeOverlay, path: &Path) -> Option<PathBuf> {
    let rest = strip_root(path, &overlay.project_root)?;
    Some(overlay.origin_root.join(rest))
}

/// `path` 是否落在 `root` 之下：先词法比对；比不上时再按规范化路径比一次。git 报的是
/// realpath（macOS 的 `/var` → `/private/var`、软链进来的项目目录），用户 / 窗口给的根可能
/// 不是。Windows 上词法比对即命中，行为不变。只用于非热路径（列根、放行判断）。
fn under_root(path: &Path, root: &Path) -> bool {
    strip_root(path, root).is_some()
        || root
            .canonicalize()
            .ok()
            .zip(path.canonicalize().ok())
            .is_some_and(|(root, path)| strip_root(&path, &root).is_some())
}

fn strip_root(path: &Path, root: &Path) -> Option<PathBuf> {
    let mut child = strip_unc_prefix(path).components();
    for expected in strip_unc_prefix(root).components() {
        if !same_component(child.next()?, expected) {
            return None;
        }
    }
    Some(child.as_path().to_path_buf())
}

fn same_component(a: Component<'_>, b: Component<'_>) -> bool {
    if cfg!(windows) {
        a.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
    } else {
        a == b
    }
}
