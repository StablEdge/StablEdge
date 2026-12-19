//! 应用启动时按账号构造 [`AgentBrowserState`]：选后端，并把 fs_guard 接成页面内
//! `file://` 请求的判定器。

use super::file_access::{deny_all, SharedFileJudge};
use super::{edge, profile, AgentBrowserState};
use crate::security::fs_guard::browser::FsGuardFileJudge;
use crate::security::FileSecurityGuard;
use std::sync::Arc;
use tokio::sync::RwLock;

#[cfg(test)]
#[path = "startup_tests.rs"]
mod tests;

/// 页面内 `file://` 请求的判定器：有 fs_guard 就与 text_file 读文件走同一入口；
/// 拿不到 fs_guard 时全部拒绝——装配缺口宁可让本地页面打不开，也不能退化成不判定。
pub(crate) fn file_judge_for(fs_guard: Option<&Arc<RwLock<FileSecurityGuard>>>) -> SharedFileJudge {
    match fs_guard {
        Some(fs_guard) => Arc::new(FsGuardFileJudge::new(fs_guard.clone())),
        None => {
            tracing::warn!(
                target: "stabledge::agent_browser",
                "agent browser has no fs_guard; every file:// request will be denied"
            );
            deny_all()
        }
    }
}

impl AgentBrowserState {
    /// 应用启动用：按环境选择后端（默认系统 Edge headless + CDP，缺失时回落
    /// `backend::fallback`：图形版内嵌 WebView2，纯终端宿主报需要 Edge），profile 目录随
    /// 账号作用域与「登录态共享」开关动态解析。
    /// 页面内的 `file://` 请求交给 `fs_guard` 判定，与 text_file 读文件走同一入口
    /// （见 [`super::file_access`]），不另立规则；传 `None` 时全部拒绝（见 [`file_judge_for`]）。
    /// Linux 上另外接上用户看得见的专用 Chrome，资料目录同样随账号作用域现取。
    pub fn for_account<'a>(
        scope: Arc<crate::state::AccountScope>,
        fs_guard: impl Into<Option<&'a Arc<RwLock<FileSecurityGuard>>>>,
    ) -> Self {
        let user_root = scope.user_root();
        let chrome_scope = Arc::clone(&scope);
        let shared_chrome = edge::select_shared_chrome(Arc::new(move || {
            profile::shared_chrome_profile_dir(&chrome_scope.user_root())
        }));
        let backend = edge::select_backend(
            Arc::new(move || profile::edge_profile_root(&scope.user_root())),
            file_judge_for(fs_guard.into()),
        );
        Self::with_backend(backend)
            .with_user_root(user_root)
            .with_shared_chrome(shared_chrome)
    }
}
