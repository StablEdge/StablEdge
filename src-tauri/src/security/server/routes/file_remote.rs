//! `/secure/file/*` 的 SSH 远程工作区分流（无独立 HTTP 路由，由
//! [`super::file`] 各 handler 在本地守卫校验前调用）。
//!
//! 判定规则与前端 `fs_dispatch` 同源（真相源都是 fs_guard 的 remote_scope）：
//! 激活远程工作区时，POSIX 绝对路径（`/` 开头）与相对路径（解析到远端项目根）
//! 命中远程白名单即走 SFTP；未命中（如宿主本机绝对路径）回落本地守卫。
//!
//! 注意：Windows 宿主上 `Path::is_absolute("/srv/x") == false`，因此远程判定
//! 必须先于「相对路径 join 本地 CWD」的解析，否则远端路径会被拼成本地路径。

use super::super::SecurityState;
use crate::remote::sftp;
use crate::security::error::SecurityError;
use crate::security::fs_guard::{FileEntry, FileSecurityGuard};
use crate::security::text_encoding::decode_text;
use crate::security::text_encoding_stream::{detect_remote_encoding, encode_as_detected};
use crate::security::thread_scope::ThreadScope;
use crate::storage::db::constants::WORKSPACE_KIND_SSH;

/// 远端命中结果：负责该路径的 profile 与解析后的远端绝对路径。
pub(super) struct RemoteTarget {
    pub profile_id: String,
    pub path: String,
    pub root: String,
}

/// 若 `path` 应走 SFTP，返回 [`RemoteTarget`]；否则 `None`（走本地守卫）。
pub(super) async fn try_remote(
    state: &SecurityState,
    path: &str,
    thread_id: Option<&str>,
) -> Option<RemoteTarget> {
    let thread_scope = if let Some(tid) = thread_id {
        let resolver = {
            let guard = state.fs_guard.read().await;
            guard.thread_scope_resolver()
        };
        Some(resolver.resolve_async(tid).await)
    } else {
        None
    };
    let guard = state.fs_guard.read().await;
    // Agent 请求按 thread 绑定解析，不能依赖前台 active workspace。
    if let Some(scope) = thread_scope {
        match &*scope {
            ThreadScope::Remote { profile_id, root } => {
                return build_target(profile_id, root, path);
            }
            ThreadScope::Composite { members, .. } => {
                // `成员名:/相对路径` 是跨主机寻址的首选协议。
                if let Some((alias, rest)) =
                    crate::security::server::extractors::split_alias_candidate(path)
                {
                    let member = scope.member_by_name(alias)?;
                    if member.kind != WORKSPACE_KIND_SSH {
                        return None;
                    }
                    return build_target(
                        member.ssh_profile_id.as_deref()?,
                        &member.path.to_string_lossy(),
                        rest.trim_start_matches(['/', '\\']),
                    );
                }
                // 兼容无别名相对路径：跟随排序第一项；第一项为 SSH 时落远端。
                if !path.starts_with('/') && !std::path::Path::new(path).is_absolute() {
                    let first = scope.default_member()?;
                    if first.kind == WORKSPACE_KIND_SSH {
                        return build_target(
                            first.ssh_profile_id.as_deref()?,
                            &first.path.to_string_lossy(),
                            path,
                        );
                    }
                    return None;
                }
                // 远端绝对路径：在组内 SSH 根中做完整路径段匹配。
                if path.starts_with('/') {
                    for member in members {
                        if member.kind != WORKSPACE_KIND_SSH {
                            continue;
                        }
                        if let Some(target) = build_target(
                            member.ssh_profile_id.as_deref()?,
                            &member.path.to_string_lossy(),
                            path,
                        ) {
                            return Some(target);
                        }
                    }
                }
                return None;
            }
            _ => {}
        }
        // 调用方已经携带 thread_id 时，只按该 thread 的权威绑定分流。新对话尚未
        // 落库或绑定解析失败（Unknown）也不能回退当前前台工作区，否则另一窗口/
        // 对话里激活的 SSH 项目会把本地 Agent 请求静默劫持到远端。
        return None;
    }

    // 只有确实没有 thread_id 的旧前端/宿主路径才按当前激活工作区
    //（含 composite 多 SSH 成员）分流。
    for (profile_id, root) in guard.active_remote_scopes() {
        if let Some(target) = build_target(profile_id, root, path) {
            return Some(target);
        }
    }
    None
}

fn build_target(profile_id: &str, root: &str, path: &str) -> Option<RemoteTarget> {
    // POSIX 绝对路径原样校验；宿主本机绝对路径（`C:\...` / UNC）永远走本地；
    // 相对路径解析到远端项目根（与 shell 分流的「cd 远端根」口径一致）。
    let candidate = if path.starts_with('/') {
        path.to_string()
    } else if std::path::Path::new(path).is_absolute() {
        return None;
    } else {
        sftp::join_remote(root, &path.replace('\\', "/"))
    };
    FileSecurityGuard::validate_remote_path_in_scope(profile_id, root, profile_id, &candidate)
        .ok()?;
    Some(RemoteTarget {
        profile_id: profile_id.to_string(),
        path: candidate,
        root: root.to_string(),
    })
}

fn remote_err(op: &str, e: crate::remote::RemoteError) -> SecurityError {
    SecurityError::SandboxExecution(format!("{op}: {} ({})", e.message, e.code))
}

/// 读取远端文本文件（UTF-8 优先，其次 GBK；`encoding` 参数对远端不生效）。
pub(super) async fn read_text(
    state: &SecurityState,
    target: &RemoteTarget,
) -> Result<String, SecurityError> {
    let sftp = state
        .remote
        .sftp(&target.profile_id)
        .await
        .map_err(|e| remote_err("sftp session", e))?;
    let bytes = sftp::read_bytes(&sftp, &target.path)
        .await
        .map_err(|e| remote_err("read", e))?;
    Ok(decode_text(&bytes)
        .map(|(text, _)| text)
        .unwrap_or_else(|| String::from_utf8_lossy(&bytes).into_owned()))
}

/// 覆盖写入远端文本文件；已存在的 GBK 文件按 GBK 写回。
pub(super) async fn write_text(
    state: &SecurityState,
    target: &RemoteTarget,
    text: &str,
) -> Result<(), SecurityError> {
    let sftp = state
        .remote
        .sftp(&target.profile_id)
        .await
        .map_err(|e| remote_err("sftp session", e))?;
    // 流式判定：整读受 `SFTP_READ_MAX_BYTES` 限制，超限会退化成 UTF-8 把大 GBK 文件转码。
    let detected = detect_remote_encoding(&sftp, &target.path)
        .await
        .ok()
        .flatten();
    let bytes = encode_as_detected(detected, text).map_err(SecurityError::Validation)?;
    sftp::write_bytes(&sftp, &target.path, &bytes)
        .await
        .map_err(|e| remote_err("write", e))
}

/// 覆盖写入远端文件（不存在则创建）。
pub(super) async fn write_bytes(
    state: &SecurityState,
    target: &RemoteTarget,
    content: &[u8],
) -> Result<(), SecurityError> {
    let sftp = state
        .remote
        .sftp(&target.profile_id)
        .await
        .map_err(|e| remote_err("sftp session", e))?;
    sftp::write_bytes(&sftp, &target.path, content)
        .await
        .map_err(|e| remote_err("write", e))
}

/// 列出远端目录直接子项（`recursive` 对远端不生效，只列一层）。
pub(super) async fn list_dir(
    state: &SecurityState,
    target: &RemoteTarget,
) -> Result<Vec<FileEntry>, SecurityError> {
    let sftp = state
        .remote
        .sftp(&target.profile_id)
        .await
        .map_err(|e| remote_err("sftp session", e))?;
    let entries = sftp::list_dir(&sftp, &target.path)
        .await
        .map_err(|e| remote_err("list", e))?;
    Ok(entries
        .into_iter()
        .map(|e| FileEntry {
            path: e.path,
            is_dir: e.is_dir,
            // SFTP 目录列表不携带 size（与前端远端目录浏览器同口径）。
            size: 0,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_builder_confines_paths_to_remote_root() {
        let target = build_target("p1", "/srv/api", "src/main.rs").unwrap();
        assert_eq!(target.path, "/srv/api/src/main.rs");
        assert_eq!(target.profile_id, "p1");
        assert_eq!(target.root, "/srv/api");

        assert!(build_target("p1", "/srv/api", "/srv/api/tests").is_some());
        assert!(build_target("p1", "/srv/api", "/srv/api-extra/secret").is_none());
        assert!(build_target("p1", "/srv/api", "../etc/passwd").is_none());
    }
}
