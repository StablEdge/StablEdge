//! 宿主还没有活动项目、也没配 Projects home 时，对话的 CWD。
//!
//! 这种状态下整体落数据目录（`user_root`）是图形版首启的老口径。纯终端宿主和云端沙箱一直处在这种状态，
//! 而 `stabledge exec --cwd`、ACP 的 `cwd` 会把对话绑到一个项目上。对话自己绑了本地项目，就该在那个
//! 项目里跑，不能被老口径盖掉：否则 Agent 的相对路径和 shell 的工作目录都落进受保护的数据目录，被拒。

use std::path::PathBuf;

use super::FileSecurityGuard;

impl FileSecurityGuard {
    /// 对话绑了本地项目（判定同 [`Self::bound_root_or_user_root`]）。没配 Projects home 时，路径校验
    /// 只对这种对话放行，范围照旧由访问范围裁决（受限档 = 全局名单 + 对话绑定的项目根）。
    pub(super) fn thread_bound_locally(&self, thread_id: Option<&str>) -> bool {
        thread_id.is_some_and(|tid| {
            self.thread_scopes
                .resolve(tid)
                .default_local_root()
                .is_some()
        })
    }

    /// 有没有可以报给 Agent 的工作目录：配了 Projects home、有活动项目，或对话自己绑了本地项目。
    /// 三样都没有时 `/secure/scope` 的 `cwd` 留空（系统提示里不写工作目录）。
    pub fn has_cwd_context(&self, thread_id: Option<&str>) -> bool {
        self.projects_home_configured
            || self.active_workspace.is_some()
            || self.thread_bound_locally(thread_id)
    }

    /// 对话绑了本地项目（单项目，或联调组排第一的是本地成员）就用它的根，否则照旧是 `user_root`。
    /// `execute` 为真时取执行落点：对话级工作树改写到工作树里（同 `cwd_path_for_thread`）。
    pub(super) fn bound_root_or_user_root(
        &self,
        thread_id: Option<&str>,
        execute: bool,
    ) -> PathBuf {
        let Some(tid) = thread_id else {
            return self.user_root.clone();
        };
        let scope = self.thread_scopes.resolve(tid);
        let Some(root) = scope.default_local_root() else {
            return self.user_root.clone();
        };
        if execute {
            if let Some(overlay) = crate::git_worktree::session(tid) {
                return Self::norm(&overlay.project_root);
            }
        }
        Self::norm(root)
    }
}
