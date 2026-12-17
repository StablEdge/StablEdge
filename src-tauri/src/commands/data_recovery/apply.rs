//! 已批准 session 的执行 / 续跑：maintenance barrier 内校验 plan hash、快照目标
//! （[`super::apply_plan`]），按依赖顺序合并各域并逐域持久化 checkpoint，失败时回滚到目标快照
//! （[`super::apply_domains`]），最后在这里收尾：重载 Skill 运行时、刷新配置与文件守卫。

use super::apply_plan::ApplyExpectation;
use super::*;

struct MaintenanceLease<'a> {
    state: &'a AppState,
}

impl Drop for MaintenanceLease<'_> {
    fn drop(&mut self) {
        self.state.end_maintenance();
    }
}

/// Apply or resume an approved session under the maintenance barrier.
pub async fn apply(
    ctx: &HostContext,
    session_id: String,
    expected_plan_hash: String,
    scope_token: Option<crate::state::AccountScopeToken>,
) -> CommandResult<RecoverySession> {
    let state = ctx.state();
    let _lifecycle_guard = state.account_scope_switch_lock.lock().await;
    let write_drain = state.account_scope_write_lock.write().await;
    crate::commands::scope_guard::require_current_scope(
        state,
        scope_token.as_ref(),
        "data_recovery_session_apply",
    )?;
    if !state.try_begin_maintenance() {
        return Err(SerializableError::retryable(
            crate::commands::scope_guard::MAINTENANCE_ACTIVE,
            "another maintenance operation is already active",
        ));
    }
    let _maintenance = MaintenanceLease { state };
    drop(write_drain);

    // Drain in-flight writes in domains still backed by independent file indexes.
    let _conversations_guard = state.conversations_index_lock.lock().await;
    let _tasks_guard = state.task_index_lock.lock().await;
    let token = scope_token.ok_or_else(|| {
        SerializableError::new(
            crate::commands::scope_guard::SCOPE_STALE,
            "recovery apply requires account scope token",
        )
    })?;
    let config_dir = state.config_dir.clone();
    let target_root = state.user_root();
    let current = CurrentAccount::from_snapshot(&state.account_scope_snapshot());
    let credential_key_compatibility = state
        .keyring
        .get_or_create_scoped_browser_vault_key(&state.account_scope_snapshot())
        .ok()
        .map(|(key_id, _key, legacy_key)| (key_id, legacy_key.is_some()));

    let mut journal = tokio::task::spawn_blocking(move || {
        let store = RecoverySessionStore::new(&config_dir);
        let expected = ApplyExpectation {
            session_id: &session_id,
            plan_hash: &expected_plan_hash,
            token: &token,
            current: &current,
        };
        let mut journal = apply_plan::prepare(&store, &config_dir, &target_root, expected)?;
        apply_domains::merge_domains(
            &store,
            &mut journal,
            &target_root,
            credential_key_compatibility.as_ref(),
        )?;
        Ok::<_, SerializableError>(journal)
    })
    .await
    .map_err(|error| {
        SerializableError::new(codes::SESSION_FAILED, format!("apply join: {error}"))
    })??;

    let mut finalize_error = refresh_runtime(state, &journal).await;
    let finalize = journal
        .checkpoint_mut(RecoveryDomain::Finalize)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    finalize.completed = finalize_error.is_none();
    finalize.error = finalize_error.take();
    if let Some(error) = finalize.error.clone() {
        finalize.counter.failed = 1;
        persist(state, &journal).await?;
        return Err(SerializableError::retryable(codes::SESSION_FAILED, error));
    }
    journal
        .transition(RecoverySessionState::Completed)
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))?;
    persist(state, &journal).await?;
    Ok(journal)
}

/// 合并后让运行时看到新数据：导入了 Skill 就重扫运行时，导入了配置 / 工作区就重载配置与文件
/// 守卫，导入了配置再按新配置启停频道。返回 Skill 重扫失败的说明（收尾可重试）。
async fn refresh_runtime(state: &AppState, journal: &RecoverySession) -> Option<String> {
    let changed = |domain| {
        journal
            .checkpoints
            .iter()
            .find(|checkpoint| checkpoint.domain == domain)
            .is_some_and(|checkpoint| checkpoint.counter.imported + checkpoint.counter.updated > 0)
    };
    let skill_imported = journal
        .checkpoints
        .iter()
        .find(|checkpoint| checkpoint.domain == RecoveryDomain::Skills)
        .is_some_and(|checkpoint| checkpoint.counter.imported > 0);
    let finalize_error = if skill_imported {
        state.skill_install.rescan().await.err().map(|error| {
            format!(
                "skills restored but runtime rescan failed ({}); retry finalization",
                error.code()
            )
        })
    } else {
        None
    };
    let config_imported = changed(RecoveryDomain::Configuration);
    if config_imported || changed(RecoveryDomain::Workspace) {
        let next_config = crate::security::UserConfig::load(&state.user_root());
        let mut next_guard = crate::security::FileSecurityGuard::new(
            &next_config,
            &state.user_root(),
            &state.conversations_dir(),
        );
        if let Ok(runtime) =
            crate::storage::workspace_runtime::WorkspaceRuntime::load(&state.user_root())
        {
            crate::storage::workspace_runtime::apply_workspace_to_guard(&mut next_guard, &runtime);
        }
        *state.user_config.write().await = next_config.clone();
        state.plugin_workspace.invalidate_blob_limits();
        *state.fs_guard.write().await = next_guard;
    }
    if config_imported {
        let enabled = state.user_config.read().await.channel_config.enabled;
        state.channel.lifecycle.set_enabled(enabled).await;
        state.channel.rebind_account_scope().await;
    }
    finalize_error
}

async fn persist(state: &AppState, journal: &RecoverySession) -> CommandResult<()> {
    let config_dir = state.config_dir.clone();
    let persisted = journal.clone();
    tokio::task::spawn_blocking(move || RecoverySessionStore::new(&config_dir).persist(&persisted))
        .await
        .map_err(|error| {
            SerializableError::new(codes::SESSION_FAILED, format!("finalize join: {error}"))
        })?
        .map_err(|error| SerializableError::new(codes::SESSION_FAILED, error))
}
