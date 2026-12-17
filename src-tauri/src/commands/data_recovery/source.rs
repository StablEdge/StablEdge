//! 来源目录：扫描命令，以及 inspect / approve / apply 共用的来源与归属校验。
//!
//! 所有接收来源目录的命令都必须走 [`resolve_owned_source`]（或其 session 版本
//! [`require_owned_session_source`]）：先确认是扫描器能枚举出的本机候选目录
//! （否则 `SOURCE_REJECTED`），再用 `ownership::is_current_account_source` 确认属于
//! 当前账号（否则 `SOURCE_NOT_OWNED`）。前端是否展示某个目录不构成授权。

use super::ownership::{is_current_account_source, CurrentAccount, OwnerLabels};
use super::scan::{self, CandidateRoot};
use super::{codes, RecoverySource};
use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use std::path::{Path, PathBuf};

/// 枚举本机属于当前账号、但不是当前容器的 identity scope 目录及其可找回数据量。
///
/// 只返回本人目录（同 scope 租户且同后端账号 ID）；其他账号与归属不明的目录一律不返回。
pub async fn list_sources(ctx: &HostContext) -> CommandResult<Vec<RecoverySource>> {
    let state = ctx.state();
    let config_dir = state.config_dir.clone();
    let snapshot = state.account_scope_snapshot();
    let current = CurrentAccount::from_snapshot(&snapshot);
    tokio::task::spawn_blocking(move || {
        scan::scan_sources(&config_dir, &snapshot.user_root, &current)
    })
    .await
    .map_err(|e| SerializableError::new(codes::SCAN_FAILED, format!("scan join: {e}")))?
    .map_err(|e| SerializableError::new(codes::SCAN_FAILED, e))
}

/// 只接受扫描器自己能枚举出的目录，杜绝把任意路径喂给合并器。
pub(super) fn resolve_source(
    config_dir: &Path,
    current_root: &Path,
    requested: &str,
) -> Result<CandidateRoot, SerializableError> {
    let requested_path = PathBuf::from(requested);
    let candidates = scan::candidate_roots(config_dir, current_root);
    let matched = candidates.into_iter().find(|candidate| {
        candidate.root == requested_path || same_file(&candidate.root, &requested_path)
    });
    matched.ok_or_else(|| {
        SerializableError::new(
            codes::SOURCE_REJECTED,
            "source_root is not a recoverable identity scope directory on this machine",
        )
    })
}

/// [`resolve_source`] 之后强制校验归属：不是本人目录就拒绝。
pub(super) fn resolve_owned_source(
    config_dir: &Path,
    current_root: &Path,
    requested: &str,
    current: &CurrentAccount,
) -> Result<PathBuf, SerializableError> {
    let candidate = resolve_source(config_dir, current_root, requested)?;
    let backend_user_id = OwnerLabels::load(config_dir).backend_user_id(&candidate);
    if !is_current_account_source(current, &candidate, backend_user_id.as_deref()) {
        return Err(SerializableError::new(
            codes::SOURCE_NOT_OWNED,
            "source_root does not belong to the current account",
        ));
    }
    Ok(candidate.root)
}

/// approve / apply 用：journal 里记下的来源目录必须仍是本人目录，且路径未被替换。
pub(super) fn require_owned_session_source(
    config_dir: &Path,
    current_root: &Path,
    source_root: &Path,
    current: &CurrentAccount,
) -> Result<(), SerializableError> {
    let validated = resolve_owned_source(
        config_dir,
        current_root,
        &source_root.to_string_lossy(),
        current,
    )?;
    if validated != source_root {
        return Err(SerializableError::new(
            codes::SESSION_FAILED,
            "recovery journal source path mismatch",
        ));
    }
    Ok(())
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}
