//! Agent 浏览器的本地文件访问守卫（`file://`）。
//!
//! 后台 Edge 以用户身份运行，宿主不判就能读到任何文件。规则不在这里另写：范围判定
//! 一律交给 [`FileAccessJudge`]，生产实现是 `security::fs_guard::browser::FsGuardFileJudge`，
//! 与 text_file 读文件走同一个 `FileSecurityGuard::validate_read_path_for_thread`。
//!
//! - [`url`]：`file://` URL → 本地路径的严格转换（UNC、`\\?\`、编码分隔符等在这里拒）；
//! - [`local_form`]：本地路径长什么样才收，每种系统一份（Windows 认盘符，其余认从根起头）；
//! - [`index_page`]：宿主生成的目录索引页（只列判定通过的条目）；
//! - [`verdict`]：单个请求的裁决（放行 / 索引页 / 拒绝），与 CDP 无关；
//! - [`codes`]：错误码与 CDP 协议常量。
//!
//! 页面内请求的拦截在 `edge::file_guard`（CDP `Fetch` + 自动附加）。

pub mod codes;
pub mod index_page;
pub mod local_form;
pub mod url;
pub mod verdict;

#[cfg(test)]
pub(crate) mod test_judge;
#[cfg(test)]
mod tests;
#[cfg(all(test, windows))]
mod tests_drive;
#[cfg(all(test, not(windows)))]
mod tests_rooted;

use super::backend::BoxFuture;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub use codes::{ERROR_FILE_URL_REJECTED, FILE_SCHEME};
// `self::`：本模块的 `url` 子模块与 `url` crate 同名，不写会被判为歧义路径。
pub use self::local_form::check_path_root;
pub use self::url::file_url_to_path;

/// 本地路径访问判定：放行时返回解析后的真实路径，拒绝时返回给模型看的原因
/// （与 text_file 被拒时同一段文案）。
pub trait FileAccessJudge: Send + Sync {
    fn check<'a>(
        &'a self,
        thread_id: &'a str,
        path: &'a Path,
    ) -> BoxFuture<'a, Result<PathBuf, String>>;
}

pub type SharedFileJudge = Arc<dyn FileAccessJudge>;

/// 拿不到 fs_guard 时的兜底：全部拒绝。启动装配（`startup::file_judge_for`）缺 guard
/// 就用它——装配遗漏宁可打不开，也不能退化成不判定。
#[derive(Debug, Default)]
pub struct DenyAllJudge;

/// [`DenyAllJudge`] 的拒绝原因。
pub const DENY_ALL_REASON: &str = "local file access is not configured for the agent browser";

impl FileAccessJudge for DenyAllJudge {
    fn check<'a>(
        &'a self,
        _thread_id: &'a str,
        _path: &'a Path,
    ) -> BoxFuture<'a, Result<PathBuf, String>> {
        Box::pin(async { Err(format!("{ERROR_FILE_URL_REJECTED}: {DENY_ALL_REASON}")) })
    }
}

pub fn deny_all() -> SharedFileJudge {
    Arc::new(DenyAllJudge)
}

/// URL 形态不合规时给模型的完整文案。
pub fn url_rejected_message(reason: &str) -> String {
    format!("{ERROR_FILE_URL_REJECTED}: {reason}")
}

/// 是否为 `file:` URL（不区分大小写，不做完整解析）。
pub fn is_file_url(url: &str) -> bool {
    url.trim()
        .get(..FILE_SCHEME.len() + 1)
        .is_some_and(|head| head.eq_ignore_ascii_case(&format!("{FILE_SCHEME}:")))
}
