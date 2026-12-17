//! 预览请求路径 → 已校验的本地文件（图形版），从 `serve.rs` 原样移出。纯终端宿主没有浏览器
//! 标签、不注册 `stabledge-preview` 协议；HTML 脚本预览端口与云盘预览各自解析路径，只复用
//! `serve.rs` 的读文件与响应拼装。

use super::constants::{DIRECTORY_INDEX_FILE, LOG_TARGET};
use super::paths::{lookup_root, parse_preview_path};
#[cfg(test)]
use super::range::PreviewLimits;
#[cfg(test)]
use super::read_budget::ReadBudget;
use super::serve::ResolvedFile;
#[cfg(test)]
use super::serve::{error_response, read_response_with_budget, read_response_with_policy};
#[cfg(test)]
use super::size_policy::SubresourcePolicy;
use crate::security::error::SecurityError;
use crate::security::path_norm::{norm, path_starts_with};
use crate::security::FileSecurityGuard;
#[cfg(test)]
use axum::http::Response;
use axum::http::StatusCode;
use std::path::{Path, PathBuf};

fn deny(root_id: &str, status: StatusCode, reason: &'static str) -> StatusCode {
    tracing::warn!(
        target: LOG_TARGET,
        root_id = root_id, status = status.as_u16(), reason = reason,
        "preview request rejected"
    );
    status
}

/// 过 `validate_path` 并确认 canonical 结果仍落在 canonical 根下（拦截符号链接逃逸）。
fn check_in_root(
    guard: &FileSecurityGuard,
    root: &Path,
    candidate: &Path,
    id: &str,
) -> Result<PathBuf, StatusCode> {
    let resolved = match guard.validate_path(&candidate.to_string_lossy()) {
        Ok(resolved) => resolved,
        Err(SecurityError::PathNotFound(_)) => return Err(StatusCode::NOT_FOUND),
        Err(_) => return Err(deny(id, StatusCode::FORBIDDEN, "fs_guard rejected")),
    };
    if !path_starts_with(&norm(&resolved), &norm(root)) {
        return Err(deny(id, StatusCode::FORBIDDEN, "escaped preview root"));
    }
    Ok(resolved)
}

/// 请求路径 → 可读文件。400 = 路径段非法；404 = 未知 root-id / 不存在 / 目录无
/// index.html；403 = fs_guard 拒绝或经符号链接逃出根。
pub(crate) fn resolve_file(
    guard: &FileSecurityGuard,
    raw_path: &str,
) -> Result<ResolvedFile, StatusCode> {
    let parsed =
        parse_preview_path(raw_path).map_err(|_| deny("-", StatusCode::BAD_REQUEST, "bad path"))?;
    let id = parsed.root_id.as_str();
    let root = lookup_root(id).ok_or_else(|| deny(id, StatusCode::NOT_FOUND, "unknown root id"))?;
    let mut candidate = root.clone();
    candidate.extend(&parsed.segments);
    let mut resolved = check_in_root(guard, &root, &candidate, id)?;
    if parsed.is_dir || resolved.is_dir() {
        if !resolved.is_dir() {
            return Err(StatusCode::NOT_FOUND);
        }
        resolved = check_in_root(guard, &root, &resolved.join(DIRECTORY_INDEX_FILE), id)?;
    }
    if !resolved.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(ResolvedFile {
        root_id: parsed.root_id,
        path: resolved,
    })
}

/// 解析 + 读取一步到位（测试入口；handler 为了少持锁分两步调用）。
#[cfg(test)]
pub(crate) fn serve(
    guard: &FileSecurityGuard,
    raw_path: &str,
    range: Option<&str>,
    head: bool,
    limits: &PreviewLimits,
) -> Response<Vec<u8>> {
    serve_with_policy(
        guard,
        raw_path,
        range,
        head,
        limits,
        &SubresourcePolicy::default(),
    )
}

/// 同 [`serve_with_policy`]，可注入在途字节预算（测试入口）。
#[cfg(test)]
pub(crate) fn serve_with_budget(
    guard: &FileSecurityGuard,
    raw_path: &str,
    range: Option<&str>,
    limits: &PreviewLimits,
    policy: &SubresourcePolicy,
    budget: &ReadBudget,
) -> Response<Vec<u8>> {
    match resolve_file(guard, raw_path) {
        Ok(file) => read_response_with_budget(&file, range, false, limits, policy, budget),
        Err(status) => error_response(status),
    }
}

/// 同 [`serve`]，可注入子资源策略（测试入口）。
#[cfg(test)]
pub(crate) fn serve_with_policy(
    guard: &FileSecurityGuard,
    raw_path: &str,
    range: Option<&str>,
    head: bool,
    limits: &PreviewLimits,
    policy: &SubresourcePolicy,
) -> Response<Vec<u8>> {
    match resolve_file(guard, raw_path) {
        Ok(file) => read_response_with_policy(&file, range, head, limits, policy),
        Err(status) => error_response(status),
    }
}
