//! Agent 浏览器 `file://` 的路径判定入口。
//!
//! 复用 text_file 读文件的同一个判定 [`FileSecurityGuard::validate_read_path_for_thread`]
//! （工作区范围、私有数据目录、产品目录、子代理报告归属、Restricted 白名单），只多收紧一处：
//! 只读通道对 terminal 日志子树的豁免不给浏览器——text_file 读日志时会过
//! `redact_terminal_log` 脱敏，浏览器直接把原文渲染给模型，没有脱敏这一步。

use super::*;
use crate::agent_browser::backend::BoxFuture;
use crate::agent_browser::file_access::{
    check_path_root, file_url_to_path, url_rejected_message, FileAccessJudge,
};
use tokio::sync::RwLock;

impl FileSecurityGuard {
    /// 浏览器加载本地路径前的判定：放行时返回解析后的真实路径。
    pub fn validate_browser_file_path(
        &self,
        path: &str,
        thread_id: Option<&str>,
    ) -> Result<PathBuf, SecurityError> {
        // 设备命名空间 / UNC 在碰文件系统前就拒：下面的 canonicalize 会打开管道、连远端。
        // 没有盘符的系统上这一步只要求路径从根起头（各系统的规则在 `file_access::local_form`）。
        check_path_root(Path::new(path))
            .map_err(|reason| SecurityError::PathTraversal(url_rejected_message(&reason)))?;
        let resolved = self.validate_read_path_for_thread(path, thread_id)?;
        if Self::is_agent_readable_log_path(&resolved) {
            return Err(Self::private_data_denial(path));
        }
        Ok(resolved)
    }
}

/// `browser_open` / `browser_navigate` 的入口判定：URL 形态不合规返回
/// `BROWSER_FILE_URL_REJECTED`，路径被拒返回与 text_file 完全相同的 [`SecurityError`]。
pub async fn check_browser_file_url(
    fs_guard: &RwLock<FileSecurityGuard>,
    thread_id: &str,
    url: &str,
) -> Result<PathBuf, SecurityError> {
    let path = file_url_to_path(url)
        .map_err(|reason| SecurityError::PathTraversal(url_rejected_message(&reason)))?;
    fs_guard
        .read()
        .await
        .validate_browser_file_path(&path.to_string_lossy(), Some(thread_id))
}

/// 页面内 `file://` 请求的生产判定器：每次判定都读最新的 guard（工作区切换、
/// 授权变化即时生效）。
pub struct FsGuardFileJudge {
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
}

impl FsGuardFileJudge {
    pub fn new(fs_guard: Arc<RwLock<FileSecurityGuard>>) -> Self {
        Self { fs_guard }
    }
}

impl FileAccessJudge for FsGuardFileJudge {
    fn check<'a>(
        &'a self,
        thread_id: &'a str,
        path: &'a Path,
    ) -> BoxFuture<'a, Result<PathBuf, String>> {
        Box::pin(async move {
            self.fs_guard
                .read()
                .await
                .validate_browser_file_path(&path.to_string_lossy(), Some(thread_id))
                .map_err(|error| error.to_string())
        })
    }
}
