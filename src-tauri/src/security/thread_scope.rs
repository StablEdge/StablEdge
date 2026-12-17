//! per-thread workspace scope 解析（硬前置 D6）。
//!
//! `cwd_for_thread` 此前忽略 thread_id、只读全局 active workspace——多流并行
//! 时后台对话的相对路径会串到前台对话的项目根；联调组多根会放大该风险。
//! 本模块把 thread → workspace 绑定（`thread.workspace_uuid`）解析为结构化
//! [`ThreadScope`]，供 `FileSecurityGuard` 按线程决定 CWD 与追加 allowlist 根。
//!
//! 绑定会变（办公室对话开聊后能换项目）：解析结果按 thread 缓存，靠每个改绑定的入口
//! 显式 [`ThreadScopeResolver::invalidate`] 保持新鲜；workspace 记录变更经
//! `FileSecurityGuard::set_workspace_runtime` 整体失效。规则与写入方的复核要求见
//! `docs/data-lifecycle.md`「对话换项目后的作用域」。

use crate::storage::db::constants::{
    WORKSPACE_KIND_COMPOSITE, WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH,
};
use crate::storage::db::{
    members_list, open_user_db, thread_workspace_binding, workspace_get, ThreadBinding,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// 结构化错误码：联调组跨根别名 `成员名:/相对路径` 的成员名未知。
/// 经 `SecurityError::Validation` 消息前缀透出，Agent 可据此自愈。
pub const ERROR_ALIAS_UNKNOWN: &str = "WORKSPACE_ALIAS_UNKNOWN";

/// 联调组成员（scope 解析视图）。
#[derive(Debug, Clone)]
pub struct ScopeMember {
    /// 成员 workspace UUID；用于跨进程稳定绑定，不能用可重命名别名代替。
    pub workspace_uuid: String,
    /// 成员名 = 跨根别名 `成员名:/相对路径` 的左部。
    pub name: String,
    /// 成员根路径。
    pub path: PathBuf,
    /// 成员 workspace kind（`local` / `ssh`）。
    pub kind: String,
    /// SSH 成员使用的连接配置；本地成员为 `None`。
    pub ssh_profile_id: Option<String>,
    /// 职责描述（进 scope hint）。
    pub role_description: String,
}

/// thread 绑定解析结果。
#[derive(Debug, Clone)]
pub enum ThreadScope {
    /// thread 行不存在（新对话尚未落库）→ 调用方回落全局现状行为。
    Unknown,
    /// 全局对话（未绑工作区）→ CWD 落 projects_home。
    Global,
    /// 单项目对话。
    Local { root: PathBuf },
    /// SSH 远程项目对话。
    Remote { profile_id: String, root: String },
    /// 多项目联调对话：按 position 排序的平级成员。
    Composite {
        name: String,
        members: Vec<ScopeMember>,
    },
}

/// Thread 绑定对应的项目记忆作用域。
///
/// 与 [`ThreadScope`] 的文件 CWD 语义分开：项目记忆只需要可信 workspace UUID，
/// 不能在解析失败时回落进程级 active workspace。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectMemoryScope {
    /// thread 不存在、ID 为空、DB/绑定解析失败或绑定悬空。
    Unknown,
    /// 明确未绑定 workspace 的全局 thread。
    Global,
    /// Local / Remote / Composite 均以 thread.workspace_uuid 作为项目记忆键。
    Project { workspace_uuid: String },
}

impl ThreadScope {
    /// 本地可访问根集合（追加进该线程的路径校验 allowlist）。
    pub fn local_roots(&self) -> Vec<PathBuf> {
        match self {
            ThreadScope::Local { root } => vec![root.clone()],
            ThreadScope::Composite { members, .. } => members
                .iter()
                .filter(|m| m.kind == WORKSPACE_KIND_LOCAL)
                .map(|m| m.path.clone())
                .collect(),
            _ => Vec::new(),
        }
    }

    /// 排序第一项的本地根（第一项是 SSH 时返回 None）。
    pub fn default_local_root(&self) -> Option<&Path> {
        match self {
            ThreadScope::Local { root } => Some(root),
            ThreadScope::Composite { members, .. } => members
                .first()
                .filter(|m| m.kind == WORKSPACE_KIND_LOCAL)
                .map(|m| m.path.as_path()),
            _ => None,
        }
    }

    /// 联调组排序第一项（仅用于无显式成员路径时的兼容落点）。
    pub fn default_member(&self) -> Option<&ScopeMember> {
        match self {
            ThreadScope::Composite { members, .. } => members.first(),
            _ => None,
        }
    }

    /// 按成员名（别名左部，大小写不敏感）查找联调组成员。
    pub fn member_by_name(&self, name: &str) -> Option<&ScopeMember> {
        match self {
            ThreadScope::Composite { members, .. } => {
                members.iter().find(|m| m.name.eq_ignore_ascii_case(name))
            }
            _ => None,
        }
    }
}

/// thread → [`ThreadScope`] 解析器（带缓存，进程内单实例、`Arc` 共享）。
#[derive(Debug)]
pub struct ThreadScopeResolver {
    user_root: PathBuf,
    cache: Mutex<HashMap<String, Arc<ThreadScope>>>,
    memory_cache: Mutex<HashMap<String, ProjectMemoryScope>>,
}

impl ThreadScopeResolver {
    pub fn new(user_root: &Path) -> Self {
        Self {
            user_root: user_root.to_path_buf(),
            cache: Mutex::new(HashMap::new()),
            memory_cache: Mutex::new(HashMap::new()),
        }
    }

    /// 解析 thread 的 workspace scope。
    ///
    /// 失败语义（DB 打不开 / 查询失败）：返回 [`ThreadScope::Unknown`]，
    /// 调用方回落全局现状行为——与"解析层坏了就锁死一切文件操作"相比，
    /// 回落现状不引入新攻击面（现状本就按全局 active 解析）。
    pub fn resolve(&self, thread_id: &str) -> Arc<ThreadScope> {
        let thread_id = thread_id.trim();
        if thread_id.is_empty() {
            return Arc::new(ThreadScope::Unknown);
        }
        // 子代理工作树：以工作树为根的单项目，不进缓存（结束即注销）。
        // 对话级工作树不在这里：对话的作用域仍是原项目，执行落点由 fs_guard 改写。
        if let Some(overlay) = crate::git_worktree::subagent_overlay(thread_id) {
            return Arc::new(ThreadScope::Local {
                root: overlay.project_root.clone(),
            });
        }
        if let Some(hit) = self
            .cache
            .lock()
            .expect("thread scope cache poisoned")
            .get(thread_id)
        {
            tracing::trace!(
                thread_id,
                event = "thread_scope_cache_hit",
                "thread scope cache"
            );
            return hit.clone();
        }
        let started = Instant::now();
        let (scope, cacheable) = self.resolve_uncached(thread_id);
        let scope = Arc::new(scope);
        // Unknown（thread 行尚未落库）不缓存：绑定随后写入时须能看到。
        if cacheable {
            self.cache
                .lock()
                .expect("thread scope cache poisoned")
                .insert(thread_id.to_string(), scope.clone());
        }
        tracing::debug!(
            thread_id,
            event = "thread_scope_cache_miss",
            elapsed_us = started.elapsed().as_micros() as u64,
            cacheable,
            "thread scope cache"
        );
        scope
    }

    /// async 路由的 cache-miss 入口：SQLite 查询在 blocking pool 执行；cache hit 不派生任务。
    pub async fn resolve_async(self: &Arc<Self>, thread_id: &str) -> Arc<ThreadScope> {
        let thread_id = thread_id.trim();
        if thread_id.is_empty() {
            return Arc::new(ThreadScope::Unknown);
        }
        if crate::git_worktree::subagent_overlay(thread_id).is_some() {
            return self.resolve(thread_id);
        }
        if let Some(hit) = self
            .cache
            .lock()
            .expect("thread scope cache poisoned")
            .get(thread_id)
            .cloned()
        {
            tracing::trace!(
                thread_id,
                event = "thread_scope_cache_hit",
                "thread scope cache"
            );
            return hit;
        }
        let resolver = Arc::clone(self);
        let thread_id = thread_id.to_string();
        tokio::task::spawn_blocking(move || resolver.resolve(&thread_id))
            .await
            .unwrap_or_else(|error| {
                tracing::warn!("thread scope blocking task failed: {error}");
                Arc::new(ThreadScope::Unknown)
            })
    }

    /// 失效单个 thread 的 scope 与项目记忆作用域缓存（见 [`memory_scope`]）。
    pub fn invalidate(&self, thread_id: &str) {
        self.cache
            .lock()
            .expect("thread scope cache poisoned")
            .remove(thread_id.trim());
        self.clear_memory_scope(Some(thread_id.trim()));
    }

    /// 清空缓存。workspace 状态变更入口（激活切换 / 删除 / 重命名）调用。
    pub fn invalidate_all(&self) {
        self.cache
            .lock()
            .expect("thread scope cache poisoned")
            .clear();
        self.clear_memory_scope(None);
    }

    fn resolve_uncached(&self, thread_id: &str) -> (ThreadScope, bool) {
        let conn = match open_user_db(&self.user_root) {
            Ok(conn) => conn,
            Err(e) => {
                tracing::warn!("thread scope: open user.db failed: {e}");
                return (ThreadScope::Unknown, false);
            }
        };
        let binding = match thread_workspace_binding(&conn, thread_id) {
            Ok(binding) => binding,
            Err(e) => {
                tracing::warn!("thread scope: binding query failed: {e}");
                return (ThreadScope::Unknown, false);
            }
        };
        match binding {
            ThreadBinding::Missing => (ThreadScope::Unknown, false),
            ThreadBinding::Global => (ThreadScope::Global, true),
            ThreadBinding::Workspace(uuid) => {
                let row = match workspace_get(&conn, &uuid) {
                    Ok(Some(row)) => row,
                    // 工作区已删（绑定悬空）：按全局处理并缓存——删除会经
                    // invalidate_all 清缓存，此处不会遮蔽后续重建。
                    Ok(None) => return (ThreadScope::Global, true),
                    Err(e) => {
                        tracing::warn!("thread scope: workspace lookup failed: {e}");
                        return (ThreadScope::Unknown, false);
                    }
                };
                match row.kind.as_str() {
                    WORKSPACE_KIND_SSH => match row.ssh_profile_id {
                        Some(profile_id) => (
                            ThreadScope::Remote {
                                profile_id,
                                root: row.path.to_string_lossy().to_string(),
                            },
                            true,
                        ),
                        None => (ThreadScope::Unknown, false),
                    },
                    WORKSPACE_KIND_COMPOSITE => match members_list(&conn, &uuid) {
                        Ok(rows) => {
                            let mut members = Vec::with_capacity(rows.len());
                            for member in rows {
                                let member_workspace =
                                    match workspace_get(&conn, &member.member_uuid) {
                                        Ok(Some(workspace)) => workspace,
                                        Ok(None) => {
                                            tracing::warn!(
                                            "thread scope: composite member workspace missing: {}",
                                            member.member_uuid
                                        );
                                            return (ThreadScope::Unknown, false);
                                        }
                                        Err(e) => {
                                            tracing::warn!(
                                                "thread scope: composite member lookup failed: {e}"
                                            );
                                            return (ThreadScope::Unknown, false);
                                        }
                                    };
                                members.push(ScopeMember {
                                    workspace_uuid: member.member_uuid,
                                    name: member.member_name,
                                    path: member.member_path,
                                    kind: member_workspace.kind,
                                    ssh_profile_id: member_workspace.ssh_profile_id,
                                    role_description: member.role_description,
                                });
                            }
                            (
                                ThreadScope::Composite {
                                    name: row.name,
                                    members,
                                },
                                true,
                            )
                        }
                        Err(e) => {
                            tracing::warn!("thread scope: members query failed: {e}");
                            (ThreadScope::Unknown, false)
                        }
                    },
                    // local 及未来未知 kind：按单项目根处理。
                    _ => (ThreadScope::Local { root: row.path }, true),
                }
            }
        }
    }
}

mod memory_scope;

#[cfg(test)]
#[path = "thread_scope/tests.rs"]
mod tests;
