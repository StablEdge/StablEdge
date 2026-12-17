//! thread → 项目记忆作用域（[`ProjectMemoryScope`]）解析与缓存。
//!
//! 预检、记忆读写每次请求都要解析一次；不缓存时每次都新开 `user.db` 连接，
//! 写入争用时会把请求拖到超时。绑定创建后不可改，所以只缓存确定结果
//! （Project / Global）；Unknown（thread 未落库、绑定悬空、开库或查询失败）
//! 不缓存，下次重新解析。失效与 [`ThreadScope`](super::ThreadScope) 缓存同源：
//! [`ThreadScopeResolver::invalidate`] / [`ThreadScopeResolver::invalidate_all`]。

use super::{ProjectMemoryScope, ThreadScopeResolver};
use crate::storage::db::{open_user_db, thread_workspace_binding, workspace_get, ThreadBinding};
use std::sync::Arc;

const CACHE_POISONED: &str = "project memory scope cache poisoned";

impl ThreadScopeResolver {
    /// 解析项目记忆使用的 workspace UUID；失败严格返回 Unknown，不做 active workspace 回退。
    pub fn project_memory_scope(&self, thread_id: &str) -> ProjectMemoryScope {
        let thread_id = thread_id.trim();
        if thread_id.is_empty() {
            return ProjectMemoryScope::Unknown;
        }
        // 子代理工作树：作用域跟随父对话；不按子代理 id 缓存，工作树注销后不留残项。
        if let Some(overlay) = crate::git_worktree::subagent_overlay(thread_id) {
            return self.project_memory_scope(&overlay.parent_thread_id);
        }
        if let Some(hit) = self.cached_memory_scope(thread_id) {
            return hit;
        }
        let scope = self.project_memory_scope_uncached(thread_id);
        if !matches!(scope, ProjectMemoryScope::Unknown) {
            self.memory_cache
                .lock()
                .expect(CACHE_POISONED)
                .insert(thread_id.to_string(), scope.clone());
        }
        scope
    }

    /// async 入口：缓存命中直接返回，未命中才在 blocking pool 开库查询。
    pub async fn project_memory_scope_async(
        self: &Arc<Self>,
        thread_id: &str,
    ) -> ProjectMemoryScope {
        let trimmed = thread_id.trim();
        if crate::git_worktree::subagent_overlay(trimmed).is_none() {
            if let Some(hit) = self.cached_memory_scope(trimmed) {
                return hit;
            }
        }
        let resolver = Arc::clone(self);
        let thread_id = thread_id.to_string();
        tokio::task::spawn_blocking(move || resolver.project_memory_scope(&thread_id))
            .await
            .unwrap_or_else(|error| {
                tracing::warn!("project memory scope blocking task failed: {error}");
                ProjectMemoryScope::Unknown
            })
    }

    fn cached_memory_scope(&self, thread_id: &str) -> Option<ProjectMemoryScope> {
        self.memory_cache
            .lock()
            .expect(CACHE_POISONED)
            .get(thread_id)
            .cloned()
    }

    pub(super) fn clear_memory_scope(&self, thread_id: Option<&str>) {
        let mut cache = self.memory_cache.lock().expect(CACHE_POISONED);
        match thread_id {
            Some(thread_id) => {
                cache.remove(thread_id);
            }
            None => cache.clear(),
        }
    }

    fn project_memory_scope_uncached(&self, thread_id: &str) -> ProjectMemoryScope {
        let conn = match open_user_db(&self.user_root) {
            Ok(conn) => conn,
            Err(error) => {
                tracing::warn!("project memory scope: open user.db failed: {error}");
                return ProjectMemoryScope::Unknown;
            }
        };
        match thread_workspace_binding(&conn, thread_id) {
            Ok(ThreadBinding::Missing) => ProjectMemoryScope::Unknown,
            Ok(ThreadBinding::Global) => ProjectMemoryScope::Global,
            Ok(ThreadBinding::Workspace(workspace_uuid)) => {
                match workspace_get(&conn, &workspace_uuid) {
                    Ok(Some(_)) => ProjectMemoryScope::Project { workspace_uuid },
                    Ok(None) => {
                        tracing::warn!(
                            "project memory scope: dangling workspace binding for thread"
                        );
                        ProjectMemoryScope::Unknown
                    }
                    Err(error) => {
                        tracing::warn!("project memory scope: workspace lookup failed: {error}");
                        ProjectMemoryScope::Unknown
                    }
                }
            }
            Err(error) => {
                tracing::warn!("project memory scope: binding query failed: {error}");
                ProjectMemoryScope::Unknown
            }
        }
    }
}

#[cfg(test)]
#[path = "memory_scope_tests.rs"]
mod tests;
