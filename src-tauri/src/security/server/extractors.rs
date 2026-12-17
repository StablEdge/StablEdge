//! 跨路由共享的请求解析 helper。
//!
//! 当前唯一成员 [`resolve_path_with_thread`]：把"相对路径 / 联调组别名 +
//! thread_id"解析为绝对路径。所有 `/secure/file/*`、search、office 路由都
//! 通过它完成路径归一，确保"thread CWD 解析 + 跨根别名"逻辑只有一份实现。

use super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::fs_guard::FileSecurityGuard;
use crate::security::thread_scope::{ThreadScope, ERROR_ALIAS_UNKNOWN};
use crate::storage::db::constants::COMPOSITE_MEMBER_NAME_MIN_CHARS;

/// 把 sidecar 传入的 `path` 与可选 `thread_id` 解析为可送入 `fs_guard`
/// 的最终路径：
///
/// - `path` 形如 `成员名:/相对路径` 且该 thread 绑定联调组：解析到对应
///   成员根；成员名未知时返回结构化错误（[`ERROR_ALIAS_UNKNOWN`]）；
/// - `path` 已是绝对路径：原样透传；`thread_id` 是子代理工作树作用域且路径落在
///   原项目根下时，改写到工作树里的同一位置；
/// - `path` 是相对路径且带 `thread_id`：以 `fs_guard.cwd_for_thread(tid)`
///   为基准 join（单项目 → 项目根；联调组 → 排序第一项，仅作兼容）；
/// - `path` 是相对路径但 `thread_id` 缺失：原样透传（守卫层会 reject 不在
///   allowed_roots 的相对路径）。
pub(super) async fn resolve_path_with_thread(
    state: &SecurityState,
    path: &str,
    thread_id: Option<&str>,
) -> Result<String, SecurityError> {
    if let Some(tid) = thread_id {
        let resolver = {
            let guard = state.fs_guard.read().await;
            guard.thread_scope_resolver()
        };
        let scope = resolver.resolve_async(tid).await;
        // 跨根别名仅在联调组对话内生效；其余场景 `名字:/...` 原样透传，
        // 不与 Windows 盘符（单字母）冲突（成员名最短 2 字符）。
        if let Some((alias, rest)) = split_alias_candidate(path) {
            if let ThreadScope::Composite { .. } = &*scope {
                let Some(member) = scope.member_by_name(alias) else {
                    return Err(SecurityError::Validation(format!(
                        "{ERROR_ALIAS_UNKNOWN}: 联调组内没有名为 '{alias}' 的成员项目"
                    )));
                };
                let joined = member.path.join(rest.trim_start_matches(['/', '\\']));
                return Ok(joined.to_string_lossy().to_string());
            }
        }
        let p = std::path::Path::new(path);
        // 工作树里的子代理照抄主对话里见过的绝对路径时，改写到工作树，不写回主工作区。
        if p.is_absolute() {
            if let Some(rebased) = crate::git_worktree::overlay(tid)
                .and_then(|overlay| crate::git_worktree::rebase_into_worktree(&overlay, p))
            {
                return Ok(terminal_log_in_origin(tid, rebased));
            }
        }
        if !p.is_absolute() {
            let guard = state.fs_guard.read().await;
            let thread_cwd = guard.cwd_for_thread(Some(tid));
            drop(guard);
            return Ok(terminal_log_in_origin(tid, thread_cwd.join(p)));
        }
    }
    Ok(path.to_string())
}

/// 会话工作树里指向 terminal 日志的路径改写回原项目：日志统一写在原项目
/// （见 `FileSecurityGuard::terminal_log_root_for_thread`），工作树里同名目录不存在。
/// 只动只读日志子树，写入仍被私有目录规则拒绝，所以不会把写操作引回主工作区。
fn terminal_log_in_origin(tid: &str, path: std::path::PathBuf) -> String {
    let path = if FileSecurityGuard::is_agent_readable_log_path(&path) {
        crate::git_worktree::session(tid)
            .and_then(|overlay| crate::git_worktree::rebase_out_of_worktree(&overlay, &path))
            .unwrap_or(path)
    } else {
        path
    };
    path.to_string_lossy().to_string()
}

/// 识别 `成员名:/相对路径` 形态的别名候选。
///
/// 判定条件（全部满足才算候选）：`:` 前的名字长度 ≥ 成员名下限（排除
/// Windows 盘符）、名字不含路径分隔符、`:` 后以 `/` 或 `\` 开头。
pub(crate) fn split_alias_candidate(path: &str) -> Option<(&str, &str)> {
    let (name, rest) = path.split_once(':')?;
    if name.chars().count() < COMPOSITE_MEMBER_NAME_MIN_CHARS {
        return None;
    }
    if name.contains(['/', '\\']) {
        return None;
    }
    if !rest.starts_with(['/', '\\']) {
        return None;
    }
    Some((name, rest))
}

#[cfg(test)]
mod tests {
    use super::split_alias_candidate;

    #[test]
    fn alias_candidate_detection() {
        // 命中：成员名 + `:/` 或 `:\`。
        assert_eq!(
            split_alias_candidate("Backend:/src/main.rs"),
            Some(("Backend", "/src/main.rs"))
        );
        assert_eq!(
            split_alias_candidate(r"Backend:\src\main.rs"),
            Some(("Backend", r"\src\main.rs"))
        );
        // 不命中：Windows 盘符（单字母）。
        assert_eq!(split_alias_candidate("C:/Users/x"), None);
        assert_eq!(split_alias_candidate(r"D:\work"), None);
        // 不命中：名字含分隔符 / 无冒号 / 冒号后非分隔符。
        assert_eq!(split_alias_candidate("a/b:/c"), None);
        assert_eq!(split_alias_candidate("plain/relative.txt"), None);
        assert_eq!(split_alias_candidate("scheme:value"), None);
    }
}
