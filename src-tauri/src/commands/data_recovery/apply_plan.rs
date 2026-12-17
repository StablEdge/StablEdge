//! apply 的前半段：载入 journal，复核归属、目标作用域、plan hash 与来源指纹；首次执行时先快照
//! 目标并转入 `Applying`，续跑时校验已有快照的完整性。

use super::*;
use crate::state::AccountScopeToken;
use std::path::Path;

/// 批准时记下、执行前必须仍然成立的条件。
pub(super) struct ApplyExpectation<'a> {
    pub session_id: &'a str,
    pub plan_hash: &'a str,
    pub token: &'a AccountScopeToken,
    pub current: &'a CurrentAccount,
}

/// 载入并复核 session；返回可以开始（或继续）逐域合并的 journal。
pub(super) fn prepare(
    store: &RecoverySessionStore,
    config_dir: &Path,
    target_root: &Path,
    expected: ApplyExpectation<'_>,
) -> Result<RecoverySession, SerializableError> {
    let mut journal = store
        .load(expected.session_id)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    require_owned_session_source(
        config_dir,
        target_root,
        &journal.source_root,
        expected.current,
    )?;
    if journal.target_scope != *expected.token || journal.plan_hash != expected.plan_hash {
        return Err(SerializableError::new(
            codes::PLAN_STALE,
            "recovery target scope or plan hash changed before apply",
        ));
    }
    if !matches!(
        journal.state,
        RecoverySessionState::Approved | RecoverySessionState::Applying
    ) {
        return Err(SerializableError::new(
            codes::SESSION_FAILED,
            "recovery session is not approved or resumable",
        ));
    }
    let current_fingerprint = fingerprint_paths(&journal.source_root, &journal.source_inputs)
        .map_err(|error| SerializableError::new(codes::SOURCE_DB_UNREADABLE, error))?;
    let options = merge_options_for_session(&journal);
    let current_plan_hash = recovery_plan_hash(&current_fingerprint, expected.token, options)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    if current_fingerprint != journal.source_fingerprint || current_plan_hash != journal.plan_hash {
        return Err(SerializableError::new(
            codes::PLAN_STALE,
            "recovery source or plan changed before apply",
        ));
    }
    if journal.state == RecoverySessionState::Approved {
        snapshot_target(store, &mut journal, target_root)?;
    } else {
        verify_snapshot(&journal)?;
    }
    Ok(journal)
}

/// 首次执行：快照目标、记下快照指纹、转入 `Applying` 并持久化。
fn snapshot_target(
    store: &RecoverySessionStore,
    journal: &mut RecoverySession,
    target_root: &Path,
) -> Result<(), SerializableError> {
    let snapshot_root = store
        .snapshot_path(&journal.session_id)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    merge::create_target_snapshot(target_root, &snapshot_root, &journal.source_inputs)
        .map_err(|error| SerializableError::new(codes::TARGET_DB_FAILED, error))?;
    journal.snapshot_fingerprint = Some(
        fingerprint_paths(&snapshot_root, &journal.source_inputs)
            .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?,
    );
    journal.snapshot_root = Some(snapshot_root);
    journal
        .transition(RecoverySessionState::Applying)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    store
        .persist(journal)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))
}

/// 续跑：已有快照的指纹必须与首次执行时记下的一致。
fn verify_snapshot(journal: &RecoverySession) -> Result<(), SerializableError> {
    let snapshot = journal.snapshot_root.as_ref().ok_or_else(|| {
        SerializableError::new(
            codes::SESSION_FAILED,
            "resumable recovery session has no target snapshot",
        )
    })?;
    let fingerprint = fingerprint_paths(snapshot, &journal.source_inputs)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    if journal.snapshot_fingerprint.as_deref() != Some(fingerprint.as_str()) {
        return Err(SerializableError::new(
            codes::SESSION_FAILED,
            "target recovery snapshot failed integrity verification",
        ));
    }
    Ok(())
}
