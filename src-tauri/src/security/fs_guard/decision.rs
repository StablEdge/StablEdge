//! 路径放行判定：本地 / 远端白名单、per-thread 校验（产品目录见 `product`）。

use super::product::product_denial_message;
use super::*;
use crate::security::subagent_report;

impl FileSecurityGuard {
    /// 校验远端路径是否在激活远程工作区的白名单内。
    ///
    /// 远端路径统一 `/` 分隔、不做本地 canonicalize；`..` 段一律拒绝
    /// （与本地 `validate_path` 同口径），其余要求以远端项目根为前缀。
    pub fn validate_remote_path(&self, profile_id: &str, path: &str) -> Result<(), SecurityError> {
        let mut last_error = None;
        for (scope_profile, scope_root) in self
            .remote_scope
            .iter()
            .chain(self.window_remote_scopes.iter())
        {
            match Self::validate_remote_path_in_scope(scope_profile, scope_root, profile_id, path) {
                Ok(()) => return Ok(()),
                Err(error) => last_error = Some(error),
            }
        }
        Err(last_error.unwrap_or_else(|| {
            SecurityError::PathTraversal(format!("No active remote workspace scope for '{path}'"))
        }))
    }

    /// 校验路径是否位于指定 SSH workspace 根内。该纯函数供 per-thread
    /// composite 路由复用，避免依赖进程级 active workspace。
    pub fn validate_remote_path_in_scope(
        scope_profile: &str,
        scope_root: &str,
        profile_id: &str,
        path: &str,
    ) -> Result<(), SecurityError> {
        if path.split('/').any(|seg| seg == "..") {
            return Err(SecurityError::PathTraversal(path.to_string()));
        }
        if scope_profile != profile_id {
            return Err(SecurityError::PathTraversal(format!(
                "Remote path '{path}' belongs to a different SSH profile"
            )));
        }
        let root = scope_root.trim_end_matches('/');
        let is_root = path.trim_end_matches('/') == root;
        let in_root = path.starts_with(&format!("{root}/"));
        if is_root || in_root {
            Ok(())
        } else {
            Err(SecurityError::PathTraversal(format!(
                "Remote path '{path}' is outside the SSH workspace root"
            )))
        }
    }

    /// 对已解析的绝对路径做三层决策（不写盘）。
    ///
    /// per-thread（D6）：访问范围按该 thread 的生效值，Restricted 白名单并入它绑定的项目根。
    pub fn classify_resolved_path_for_thread(
        &self,
        resolved: &Path,
        thread_id: Option<&str>,
    ) -> PathDecision {
        if Self::path_has_private_data_component(resolved) {
            return PathDecision::Deny;
        }

        if self.product_blocking_root(resolved).is_some()
            || self
                .subagent_report_thread_error(resolved, thread_id)
                .is_some()
        {
            return PathDecision::Deny;
        }

        match self.access_scope_for_thread(thread_id) {
            AccessScope::Full => {
                let is_blocked = self
                    .blocked_paths
                    .iter()
                    .any(|blocked| Self::path_starts_with(resolved, blocked));
                if is_blocked {
                    PathDecision::Deny
                } else {
                    PathDecision::Allow
                }
            }
            AccessScope::Restricted => {
                let extra_roots = self.scope_extra_roots(thread_id);
                let in_scope = self
                    .allowed_paths
                    .iter()
                    .chain(extra_roots.iter())
                    .any(|root| Self::path_starts_with(resolved, root));
                if in_scope {
                    PathDecision::Allow
                } else {
                    PathDecision::Ask
                }
            }
        }
    }

    /// `resolved` 落在哪个对话的子代理报告目录里（不在报告目录时为 `None`）。
    pub(super) fn subagent_report_owner(&self, resolved: &Path) -> Option<String> {
        if !Self::path_starts_with(resolved, &self.conversations_dir) {
            return None;
        }
        let base_len = Self::strip_unc_prefix(&self.conversations_dir)
            .components()
            .count();
        let rest: PathBuf = Self::strip_unc_prefix(resolved)
            .components()
            .skip(base_len)
            .collect();
        subagent_report::report_owner_from_relative(&rest)
    }

    /// 子代理报告只给本对话读：带着别的 `thread_id` 访问时给出拒绝文案。
    /// 不带 `thread_id` 的调用来自宿主内部，沿用对话目录的既有豁免；隔离工作树里的
    /// 子代理按父对话算，主 Agent 可以把报告交给它接着用。
    fn subagent_report_thread_error(
        &self,
        resolved: &Path,
        thread_id: Option<&str>,
    ) -> Option<String> {
        let owner = self.subagent_report_owner(resolved)?;
        let caller = subagent_report::reader_thread(thread_id?);
        (owner != caller).then(|| subagent_report::other_thread_message(&owner))
    }

    /// 子代理报告目录只读：只有 `/secure/subagent-report/write` 能写。
    pub(super) fn deny_subagent_report_write(&self, resolved: &Path) -> Result<(), SecurityError> {
        if self.subagent_report_owner(resolved).is_some() {
            return Err(SecurityError::PathTraversal(format!(
                "{}: 子代理报告目录只读，只有研究子代理的 write_report 能写；需要修改时请另存到项目里",
                subagent_report::ERROR_READ_ONLY
            )));
        }
        Ok(())
    }

    /// 写入前的路径裁决（`write_file_bytes` 与云盘下载落盘共用）：工作区边界 → 子代理报告
    /// 目录只读 → 按仓库定位的沙箱里所选仓库之外只读。
    pub fn validate_write_target(
        &self,
        path: &str,
        thread_id: Option<&str>,
    ) -> Result<PathBuf, SecurityError> {
        let resolved = self.validate_path_for_thread(path, thread_id)?;
        self.deny_subagent_report_write(&resolved)?;
        if let Some(message) =
            thread_id.and_then(|id| crate::git_worktree::sandbox::write_denial(id, &resolved))
        {
            return Err(SecurityError::PathTraversal(message));
        }
        Ok(resolved)
    }

    pub fn validate_path(&self, path: &str) -> Result<PathBuf, SecurityError> {
        self.validate_path_for_thread(path, None)
    }

    /// per-thread 路径校验（硬前置 D6）。
    ///
    /// 与 [`Self::validate_path`] 的差异：
    /// - 相对路径基准 = 该 thread 的 workspace CWD（联调组仅作兼容，推荐显式别名），
    ///   而非全局 active workspace；
    /// - Restricted 白名单在全局 allowlist 之外并入该 thread 绑定的项目根
    ///   （联调组 = 全体成员根），并行对话互不越界也互不阻塞。
    pub fn validate_path_for_thread(
        &self,
        path: &str,
        thread_id: Option<&str>,
    ) -> Result<PathBuf, SecurityError> {
        self.validate_path_with_access(path, thread_id, PathAccess::Any)
    }

    /// 只读通道（read / search / list）的路径校验：在 [`Self::validate_path_for_thread`]
    /// 之上额外放行私有目录里的 terminal 日志子树，其余判定完全相同。
    pub fn validate_read_path_for_thread(
        &self,
        path: &str,
        thread_id: Option<&str>,
    ) -> Result<PathBuf, SecurityError> {
        self.validate_path_with_access(path, thread_id, PathAccess::Read)
    }

    fn validate_path_with_access(
        &self,
        path: &str,
        thread_id: Option<&str>,
        access: PathAccess,
    ) -> Result<PathBuf, SecurityError> {
        let is_private = |candidate: &Path| match access {
            PathAccess::Any => Self::path_has_private_data_component(candidate),
            PathAccess::Read => Self::path_has_private_data_component_for_read(candidate),
        };
        if !self.projects_home_configured && !self.thread_bound_locally(thread_id) {
            return Err(SecurityError::PathTraversal(
                "Global workspace folder is not configured".to_string(),
            ));
        }
        if path.contains("..") {
            return Err(SecurityError::PathTraversal(path.to_string()));
        }

        let target = PathBuf::from(path);
        if is_private(&target) {
            return Err(Self::private_data_denial(path));
        }

        let resolved = if target.is_absolute() {
            if target.exists() {
                target
                    .canonicalize()
                    .map_err(|_| SecurityError::PathNotFound(path.to_string()))?
            } else {
                Self::resolve_with_pending_segments(&target, path)?
            }
        } else {
            let base = if thread_id.is_some() {
                self.cwd_path_for_thread(thread_id)
            } else {
                self.default_cwd.clone()
            };
            let abs_path = base.join(&target);
            if abs_path.exists() {
                abs_path
                    .canonicalize()
                    .map_err(|_| SecurityError::PathNotFound(path.to_string()))?
            } else {
                Self::resolve_with_pending_segments(&abs_path, path)?
            }
        };

        if is_private(&resolved) {
            return Err(Self::private_data_denial(path));
        }

        // 产品目录保护与 access_scope 正交：硬保护层任何情况下都拦，软保护层认
        // 用户白名单或插件创建模式的授予（见 `product_scope`）。
        if let Some((root, kind)) = self.product_blocking_root_kind(&resolved) {
            return Err(SecurityError::PathTraversal(product_denial_message(
                path, root, kind,
            )));
        }
        if let Some(message) = self.subagent_report_thread_error(&resolved, thread_id) {
            return Err(SecurityError::PathTraversal(message));
        }

        match self.access_scope_for_thread(thread_id) {
            AccessScope::Restricted => {
                let extra_roots = self.scope_extra_roots(thread_id);
                let in_scope = self
                    .allowed_paths
                    .iter()
                    .chain(extra_roots.iter())
                    .any(|root| Self::path_starts_with(&resolved, root));
                if !in_scope {
                    return Err(SecurityError::PathTraversal(format!(
                        "Path '{}' is outside allowed directories",
                        path
                    )));
                }
            }
            AccessScope::Full => {
                let is_blocked = self
                    .blocked_paths
                    .iter()
                    .any(|blocked| Self::path_starts_with(&resolved, blocked));
                if is_blocked {
                    return Err(SecurityError::PathTraversal(format!(
                        "Path '{}' is inside a protected system directory",
                        path
                    )));
                }
            }
        }

        Ok(resolved)
    }
}

/// 路径校验的访问口径：只读通道多放行 terminal 日志子树。
#[derive(Clone, Copy)]
enum PathAccess {
    Any,
    Read,
}
