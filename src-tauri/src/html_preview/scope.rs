//! 会话能读哪些文件：开会话时的判定（[`plan_session`]）与每次请求的判定（[`resolve_request`]）。
//!
//! 范围 = 入口文件所在目录及其子目录（不含上级目录），并且只限 [`SERVED_EXTENSIONS`]。
//! 每次请求依次检查：路径段合法（拒绝 `.`、`..`、含 `/` `\` `:` NUL 的段）→ 扩展名在白名单里
//! → canonicalize 后仍在根目录下（拦截符号链接逃逸）→ `fs_guard`（打开时通过了的会话）或
//! 受保护目录（工作区外的会话）→ 是普通文件。不列目录。

use super::constants::{PAGE_EXTENSIONS, SERVED_EXTENSIONS};
use super::session::PreviewSession;
use crate::security::error::SecurityError;
#[cfg(any(test, feature = "gui"))]
use crate::security::path_norm::{is_filesystem_root, strip_unc_prefix};
use crate::security::path_norm::{norm, path_starts_with};
use crate::security::FileSecurityGuard;
use axum::http::StatusCode;
use std::path::{Path, PathBuf};

/// 开会话被拒的原因。
#[cfg(any(test, feature = "gui"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OpenRefusal {
    NotFound,
    NotHtml,
    /// 受保护目录，或文件直接放在盘符根下（根目录 = 整个盘）。
    Denied(&'static str),
}

/// 开会话的判定结果。`in_workspace` 供前端决定默认联网档位（工作区外默认「不联网」）。
#[cfg(any(test, feature = "gui"))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionPlan {
    pub root: PathBuf,
    pub entry: String,
    pub guarded: bool,
    pub in_workspace: bool,
}

fn ext_in(path: &Path, list: &[&str]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| list.iter().any(|known| known.eq_ignore_ascii_case(ext)))
}

pub(crate) fn is_page(path: &Path) -> bool {
    ext_in(path, PAGE_EXTENSIONS)
}

fn under_product_blocked(guard: &FileSecurityGuard, resolved: &Path) -> bool {
    guard
        .product_blocked()
        .into_iter()
        .any(|root| path_starts_with(resolved, &norm(root)))
}

/// 文件是否落在工作区 / 允许根下（盘符根不算）。
#[cfg(any(test, feature = "gui"))]
fn in_workspace(guard: &FileSecurityGuard, resolved: &Path) -> bool {
    guard
        .allowed_roots()
        .iter()
        .chain(guard.workspace_paths())
        .map(PathBuf::as_path)
        .chain(guard.active_workspace())
        .map(norm)
        .any(|root| !is_filesystem_root(&root) && path_starts_with(resolved, &root))
}

/// 用户在编辑器里打开了 `path`，要给它开脚本预览会话。
///
/// 通过 `fs_guard` 的文件开「受守卫」会话；`fs_guard` 拒绝的（工作区外，比如下载目录）
/// 仍然开，因为是用户亲手打开的，但之后每次请求只能读同目录里白名单类型的文件，
/// 前端默认「不联网」。受保护目录与盘符根下的文件一律不开。
#[cfg(any(test, feature = "gui"))]
pub(crate) fn plan_session(
    guard: &FileSecurityGuard,
    path: &Path,
) -> Result<SessionPlan, OpenRefusal> {
    if !is_page(path) {
        return Err(OpenRefusal::NotHtml);
    }
    let (resolved, guarded) = match guard.validate_path(&path.to_string_lossy()) {
        Ok(resolved) => (norm(&resolved), true),
        Err(SecurityError::PathNotFound(_)) => return Err(OpenRefusal::NotFound),
        Err(_) => (
            path.canonicalize().map_err(|_| OpenRefusal::NotFound)?,
            false,
        ),
    };
    if !resolved.is_file() {
        return Err(OpenRefusal::NotFound);
    }
    if under_product_blocked(guard, &resolved) {
        return Err(OpenRefusal::Denied("protected directory"));
    }
    let resolved = strip_unc_prefix(&resolved).to_path_buf();
    let root = resolved
        .parent()
        .ok_or(OpenRefusal::NotFound)?
        .to_path_buf();
    if is_filesystem_root(&root) {
        return Err(OpenRefusal::Denied("filesystem root"));
    }
    let entry = resolved
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(OpenRefusal::NotFound)?
        .to_string();
    Ok(SessionPlan {
        in_workspace: guarded && in_workspace(guard, &resolved),
        root,
        entry,
        guarded,
    })
}

fn segment_is_safe(seg: &str) -> bool {
    !seg.is_empty() && !matches!(seg, "." | "..") && !seg.contains(['/', '\\', ':', '\0'])
}

/// 把路由里的 `{*path}`（仍是 percent-encoded）解析成会话根下的文件。
///
/// 400 = 路径段非法；403 = 类型不在白名单、逃出根目录、`fs_guard` 拒绝或在受保护目录；
/// 404 = 不存在或是目录。
pub(crate) fn resolve_request(
    guard: &FileSecurityGuard,
    session: &PreviewSession,
    raw_path: &str,
) -> Result<PathBuf, StatusCode> {
    let mut candidate = session.root.clone();
    for raw in raw_path.split('/') {
        let decoded = urlencoding::decode(raw).map_err(|_| StatusCode::BAD_REQUEST)?;
        if !segment_is_safe(&decoded) {
            return Err(StatusCode::BAD_REQUEST);
        }
        candidate.push(decoded.as_ref());
    }
    if !ext_in(&candidate, SERVED_EXTENSIONS) {
        return Err(StatusCode::FORBIDDEN);
    }
    let resolved = candidate
        .canonicalize()
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !path_starts_with(&resolved, &session.root) {
        return Err(StatusCode::FORBIDDEN);
    }
    if session.guarded {
        match guard.validate_path(&resolved.to_string_lossy()) {
            Ok(_) => {}
            Err(SecurityError::PathNotFound(_)) => return Err(StatusCode::NOT_FOUND),
            Err(_) => return Err(StatusCode::FORBIDDEN),
        }
    } else if under_product_blocked(guard, &resolved) {
        return Err(StatusCode::FORBIDDEN);
    }
    if !resolved.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(resolved)
}
